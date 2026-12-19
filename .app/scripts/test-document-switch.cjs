const assert = require('node:assert/strict');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
const { chromium } = require('playwright');

const app = pathToFileURL(resolve(__dirname, '../../md-studio.html')).href;
const A = '# Original\n\nSomente A.\n';
const B = '# Novo\n\nSomente B.\n';

test('troca e gravação no HTML aberto offline', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined
  });
  try {
    const page = await browser.newPage({ offline: true, acceptDownloads: true });
    await page.addInitScript(() => {
      window.files = {};
      window.picks = [];
      window.allowDiscard = true;
      window.confirm = () => { window.confirmCount = (window.confirmCount || 0) + 1; return window.allowDiscard; };
      window.handleFor = (name) => ({
        name,
        getFile: async () => new File([window.files[name]], name),
        queryPermission: async () => {
          if (window.waitPermission) await new Promise(resolve => { window.releasePermission = resolve; });
          return 'granted';
        },
        createWritable: async () => ({
          write: async text => { window.files[name] = text; },
          close: async () => {}
        })
      });
      window.showOpenFilePicker = async () => {
        const name = window.picks.shift();
        if (!name) throw new DOMException('Cancelado', 'AbortError');
        return [window.handleFor(name)];
      };
      window.showSaveFilePicker = async ({ suggestedName }) => {
        window.suggested = suggestedName;
        return window.handleFor('destino.md');
      };
    });
    await page.goto(app);
    await page.evaluate(({ A, B }) => {
      window.files = { 'a.md': A, 'b.md': B };
      window.picks.push('a.md');
    }, { A, B });
    const rendered = (value) => page.waitForFunction(text => document.querySelector('#content').textContent.includes(text), value);
    const open = () => page.keyboard.press('Control+o');
    const save = () => page.locator('#btnSave').click();
    const files = () => page.evaluate(() => ({ ...window.files }));
    const drop = (text, name) => page.evaluate(({ text, name }) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([text], name));
      document.dispatchEvent(new DragEvent('drop', { dataTransfer, cancelable: true }));
    }, { text, name });

    await open();
    await rendered('Somente A.');
    await save();
    assert.equal((await files())['a.md'], A);

    await drop(B, 'b.md');
    await rendered('Somente B.');
    await save();
    assert.equal((await files())['a.md'], A, 'arrastar B não pode sobrescrever A');
    assert.equal(await page.evaluate(() => window.suggested), 'b.md');
    assert.deepEqual(await files(), { 'a.md': A, 'b.md': B, 'destino.md': B });

    await page.evaluate(() => window.picks.push('a.md'));
    await open();
    await rendered('Somente A.');
    await page.locator('#btnSource').click();
    await open(); // cancelar o seletor não muda o documento nem a origem
    assert.equal(await page.locator('#editor').inputValue(), A);
    await page.evaluate(() => window.picks.push('b.md'));
    await open();
    await rendered('Somente B.');
    await save();
    assert.equal((await files())['b.md'], B);

    await page.locator('#btnSource').click();
    await page.locator('#editor').fill(B + 'Edição pendente.');
    await page.evaluate(() => { window.allowDiscard = false; });
    await drop(A, 'a.md');
    await page.waitForFunction(() => window.confirmCount === 1);
    assert.equal(await page.locator('#editor').inputValue(), B + 'Edição pendente.');
    await page.evaluate(() => { window.allowDiscard = true; window.waitPermission = true; });
    await save();
    await page.waitForFunction(() => typeof window.releasePermission === 'function');
    await drop(A, 'a.md');
    await rendered('Somente A.');
    await page.evaluate(() => { window.waitPermission = false; window.releasePermission(); });
    await page.waitForFunction(() => !saveInProgress);
    assert.equal((await files())['b.md'], B);

    await page.evaluate(() => { window.showSaveFilePicker = undefined; });
    const downloadPromise = page.waitForEvent('download');
    await save();
    const download = await downloadPromise;
    assert.equal(download.suggestedFilename(), 'a.md');
    const stream = await download.createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString('utf8'), A);
    assert.equal((await files())['a.md'], A);
  } finally {
    await browser.close();
  }
});
