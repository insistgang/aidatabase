import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer as createHttpServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { createServer } from 'vite';

// Browser tooling is installed separately so npm test remains dependency-light.
const playwrightModule = process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href
  : 'playwright';
const { chromium } = await import(playwrightModule);

test('StrictMode sends each answer, level result and victory once across clicks and reloads', async () => {
  const events = [];
  const backend = createHttpServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    events.push(JSON.parse(Buffer.concat(chunks).toString()));
    response.setHeader('Content-Type', 'application/json');
    response.end('{"status":"ok"}');
  });
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  const previousTarget = process.env.LEARNING_API_PROXY_TARGET;
  process.env.LEARNING_API_PROXY_TARGET = `http://127.0.0.1:${backend.address().port}`;
  let vite, browser;
  try {
    vite = await createServer({
      server: { host: '127.0.0.1', port: 0 },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    await vite.listen();
    browser = await chromium.launch({
      headless: true,
      ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}),
    });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const count = (type) => events.filter((event) => event.event_type === type).length;
    const settle = () => page.waitForLoadState('networkidle');
    const doubleClick = async (locator) => {
      await locator.evaluate((button) => { button.click(); button.click(); });
      await settle();
    };
    const submit = async () => {
      await page.locator('div.cursor-pointer').filter({ has: page.locator('span') }).first().click();
      await doubleClick(page.getByRole('button', { name: '提交答案' }));
    };
    await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`);
    await settle();
    assert.equal(count('visit'), 1);
    await page.getByPlaceholder('请输入你的名字').fill('Fixture Learner');
    await page.getByPlaceholder('请输入你的名字').press('Enter');
    await page.getByRole('button', { name: '开始新旅程' }).click();
    await page.getByRole('button', { name: /数据库基础.*待挑战/ }).click();
    await submit();
    assert.equal(count('answer'), 1);
    const savedAnswerState = await page.evaluate(() => localStorage.getItem('kolm_game_state:player:Fixture%20Learner'));
    await page.reload();
    await settle();
    assert.equal(count('visit'), 2);
    assert.equal(await page.getByPlaceholder('请输入你的名字').inputValue(), 'Fixture Learner');
    await submit();
    assert.equal(count('answer'), 1, 'a saved answer must not be reported again');
    assert.equal(await page.evaluate(() => localStorage.getItem('kolm_game_state:player:Fixture%20Learner')), savedAnswerState);
    await doubleClick(page.getByRole('button', { name: '下一题' }));
    await page.getByText('第 2 / 3 题', { exact: true }).waitFor();
    await submit();
    await doubleClick(page.getByRole('button', { name: '下一题' }));
    await page.getByText('第 3 / 3 题', { exact: true }).waitFor();
    await submit();
    await doubleClick(page.getByRole('button', { name: '查看结果' }));
    assert.equal(count('answer'), 3);
    assert.equal(count('level_result'), 1);
    await page.reload();
    await settle();
    assert.equal(count('level_result'), 1);
    // An isolated completed-game fixture exercises the final return action.
    await page.evaluate(() => {
      const key = 'kolm_game_state:player:Fixture%20Learner';
      const saved = JSON.parse(localStorage.getItem(key));
      saved.levelStatus = saved.levelStatus.map(() => 'completed');
      localStorage.setItem(key, JSON.stringify(saved));
    });
    await page.reload();
    await doubleClick(page.getByRole('button', { name: /^(继续航行|返回地图)$/ }));
    assert.equal(count('victory'), 1);
    await page.reload();
    await settle();
    assert.equal(count('victory'), 1);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await vite?.close();
    await new Promise((done) => backend.close(done));
    if (previousTarget === undefined) delete process.env.LEARNING_API_PROXY_TARGET;
    else process.env.LEARNING_API_PROXY_TARGET = previousTarget;
  }
});
