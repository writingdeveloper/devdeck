// Windows harness: the cockpit's quick replies, session timeline, image markup sent back to the
// session, and documents received for a session from another machine. A fixture `claude` draws a
// Claude-shaped screen and records every byte typed into it, over an isolated HOME whose transcript
// holds the matching prompts, replies and screenshots. Never starts a real agent.
// Run with npm run qa:cockpit-tools.
import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sandboxDir } from './sandbox.mjs';

const root = resolve(process.argv[2] ?? dirname(dirname(fileURLToPath(import.meta.url))));
if (process.platform !== 'win32') { console.log('SKIP: Windows native PTY required'); process.exit(0); }
const shots = resolve(process.argv[3] ?? join(root, 'qa', 'shots', 'cockpit-tools'));
mkdirSync(shots, { recursive: true });
const { closeElectron } = await import('file:///' + join(root, 'qa', 'electron-lifecycle.mjs').replace(/\\/g, '/'));

const sandbox = sandboxDir('devdeck-cockpit-tools-');
const repo = join(sandbox, 'tools-workspace');
const bin = join(sandbox, 'bin');
const profile = join(sandbox, 'profile');
const home = join(profile, 'home');
for (const p of [repo, bin, home]) mkdirSync(p, { recursive: true });
execFileSync('git', ['init', '-q', '-b', 'qa-tools'], { cwd: repo });
// A first commit, so a separate workspace (a git worktree) can be started from it.
writeFileSync(join(repo, 'README.md'), '# tools\n');
execFileSync('git', ['-c', 'user.email=qa@example.invalid', '-c', 'user.name=QA', 'add', '.'], { cwd: repo });
execFileSync('git', ['-c', 'user.email=qa@example.invalid', '-c', 'user.name=QA', 'commit', '-q', '-m', 'first'], { cwd: repo });

const sid = '7a1c2b3d-2222-4333-8444-955566667777';
const tdir = join(home, '.claude', 'projects', repo.replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(tdir, { recursive: true });
const transcript = join(tdir, sid + '.jsonl');
const typedLog = join(bin, 'typed.log');
// One file per fixture agent, named by its pid, holding the pid of the helper it started outside its console.
const helpers = join(sandbox, 'helpers');
mkdirSync(helpers, { recursive: true });
const png = (f) => readFileSync(join(root, f)).toString('base64');
const at = (min) => new Date(Date.now() - min * 60_000).toISOString();
const said = (text, min) => ({ type: 'assistant', timestamp: at(min), message: { role: 'assistant', content: [{ type: 'text', text }] } });
const call = (id, name, min, input = {}) => ({ type: 'assistant', timestamp: at(min), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const shot = (id, data, min) => ({ type: 'user', timestamp: at(min), message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }] }] } });
const prompt = (text, min) => ({ type: 'user', timestamp: at(min), cwd: repo, sessionId: sid, message: { role: 'user', content: text } });
writeFileSync(transcript, [
  prompt('로그인 화면 확인해줘', 30),
  said('로그인 페이지를 열어 보겠습니다.', 29),
  call('s1', 'mcp__playwright__browser_take_screenshot', 29, { element: 'Submit button' }),
  shot('s1', png('docs/demo/poster.png'), 29),
  said('제출 버튼이 비활성 상태입니다.', 28),
  prompt('다음 단계', 10),
  said('바탕화면도 확인했습니다.', 9),
].map((l) => JSON.stringify(l)).join('\n') + '\n');

const SHADE = '\x1b[48;5;237m';
const RESET = '\x1b[0m';
const BG_ID = '0a1b2c3d';
const BG_SESSION = '0a1b2c3d-1111-4222-8333-944455556666';
writeFileSync(join(bin, 'agent.js'), `
const fs = require('fs');
// \`claude agents --json --all\`: one background session waiting on the person.
if (process.argv.includes('agents') && process.argv.includes('--json')) {
  process.stdout.write(JSON.stringify([
    { id: ${JSON.stringify(BG_ID)}, cwd: ${JSON.stringify(repo)}, kind: 'background', startedAt: Date.now() - 60000, sessionId: ${JSON.stringify(BG_SESSION)}, name: '백그라운드 QA 작업', state: 'blocked' },
    { pid: 1, cwd: ${JSON.stringify(repo)}, kind: 'interactive', startedAt: Date.now(), sessionId: ${JSON.stringify(sid)}, name: 'x', status: 'busy' },
  ]));
  process.exit(0);
}
if (process.argv.includes('attach')) process.stdout.write('ATTACHED:' + process.argv[process.argv.indexOf('attach') + 1] + '\\r\\n');
const out = (s) => process.stdout.write(s.replace(/\\n/g, '\\r\\n'));
const filler = (tag, n) => Array.from({ length: n }, (_, i) => '  ' + tag + ' output line ' + i).join('\\n') + '\\n';
out(${JSON.stringify(SHADE)} + '❯ 로그인 화면 확인해줘' + ${JSON.stringify(RESET)} + '\\n');
out('● playwright - browser_take_screenshot (MCP)(element: "Submit button")\\n  ⎿  [Image]\\n');
out(filler('first', 70));
out(${JSON.stringify(SHADE)} + '❯ 다음 단계' + ${JSON.stringify(RESET)} + '\\n');
out(filler('second', 70));
out('────────────────────────────────\\n❯ \\n────────────────────────────────\\n');
// A hyperlink the way Claude Code prints one (OSC 8): the address is in the escape, not in the text.
out('  report: \\x1b]8;;https://example.com/osc8-target?x=1\\x07OSC8LABEL\\x1b]8;;\\x07\\n');
out('FIXTURE_READY\\n');
// What a real agent leaves running outside its console: something started hidden and detached (a dev
// server, an MCP server). node-pty's own kill does not reach it; closing the session has to.
const helper = require('child_process').spawn(process.execPath, ['-e', 'setInterval(function () {}, 1e9)'], { detached: true, windowsHide: true, stdio: 'ignore' });
helper.unref();
fs.writeFileSync(require('path').join(${JSON.stringify(helpers)}, String(process.pid)), String(helper.pid));
// Claude Code's status protocol (OSC 7501): ask the terminal, then report once answered.
const status = (fields) => process.stdout.write('\\x1b]7501;' + fields + '\\x07');
const b64 = (s) => Buffer.from(s).toString('base64');
process.stdout.write('\\x1b]7501;?\\x07');
let seenInput = '';
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on('data', (d) => {
  fs.appendFileSync(${JSON.stringify(typedLog)}, d);
  seenInput += d.toString();
  if (seenInput.includes('\\x1b]7501;?')) { seenInput = seenInput.replace('\\x1b]7501;?', ''); status('state=working:app=claude-code:progress=30:msg=' + b64('테스트 실행 중')); }
  if (seenInput.includes('BLOCKME')) { seenInput = ''; status('state=blocked:app=claude-code:kind=permission:msg=' + b64('Bash')); }
  if (seenInput.includes('DONEME')) { seenInput = ''; status('state=done:app=claude-code:msg=' + b64('로그인 버그를 고쳤습니다')); }
});
setInterval(() => {}, 1 << 30);
`);
writeFileSync(join(bin, 'claude.cmd'), '@echo off\r\nnode "%~dp0agent.js" %*\r\n');

writeFileSync(join(profile, 'state.json'), JSON.stringify({ projects: {}, settings: {
  language: 'ko', folders: [{ path: repo, kind: 'repo' }], viewMode: 'list',
  // An install updated from 1.41.0, with Claude's status signal turned on.
  whatsNewSeen: '1.41.0', programStatus: true,
  cockpitSessions: [{ tileId: 'tile-tools-1', projectPath: repo, name: 'tools-workspace', sessionId: sid, agentId: 'claude', label: 'Tools QA', lastActiveMs: Date.now() }],
} }));
const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDECODE: '', CLAUDE_CODE_SSE_PORT: '', CLAUDE_CODE_ENTRYPOINT: '' };
const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
env[pathKey] = bin + ';' + env[pathKey];

// DEVDECK_EXECUTABLE runs it against a packaged build (release.yml), where the bundled ConPTY is what ships.
const executablePath = process.env.DEVDECK_EXECUTABLE;
const app = await electron.launch({ ...(executablePath ? { executablePath: resolve(executablePath) } : {}), args: [...(executablePath ? [] : ['.']), '--user-data-dir=' + profile, '--no-sandbox', '--disable-gpu'], cwd: root, env });
const errors = [];
let failed = false;
const check = async (name, fn) => { await fn(); console.log('PASS ' + name); };
const typed = () => (existsSync(typedLog) ? readFileSync(typedLog, 'utf8') : '');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Every fixture agent that got as far as starting its helper: { agent: pid, helper: pid }.
const startedHelpers = () => readdirSync(helpers).map((f) => ({ agent: Number(f), helper: Number(readFileSync(join(helpers, f), 'utf8') || 0) })).filter((h) => h.helper > 0);
// The agent of the workspace session that the clean-up closes, once it is known.
let workspaceAgent = null;
const waitTyped = async (needle, ms = 8000) => {
  for (const until = Date.now() + ms; Date.now() < until; await new Promise((r) => setTimeout(r, 100))) if (typed().includes(needle)) return;
  assert.fail(`the session never received ${JSON.stringify(needle)}; got ${JSON.stringify(typed().slice(-200))}`);
};
try {
  const win = await app.firstWindow();
  win.setDefaultTimeout(15000);
  win.on('pageerror', (e) => errors.push(String(e)));
  win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const topRow = () => win.evaluate(() => document.querySelector('.ck-term.show .xterm-rows > div')?.textContent ?? '');

  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  await check('after an update, What\'s new lists what changed and shows where it is', async () => {
    await win.waitForSelector('.wn-dialog', { timeout: 20000 });
    assert.equal(await win.locator('#wn-title').textContent(), `DevDeck ${version}의 새로운 기능`);
    // Only what is newer than the version the person last saw.
    const versions = await win.locator('.wn-version').allTextContents();
    assert.ok(versions.length >= 1 && !versions.includes('v1.41.0'), versions.join(','));
    await win.screenshot({ path: join(shots, '0-whats-new.png') });
    await win.locator('.wn-card', { hasText: 'Claude가 직접 상태를 알려 줍니다' }).locator('.wn-show').click();
    await win.waitForSelector('.wn-dialog', { state: 'detached' });
    await win.waitForSelector('#settings-form .set-row.dd-spotlight #set-program-status');
    assert.equal(await win.locator('#set-program-status').isChecked(), true);
    await win.screenshot({ path: join(shots, '0-spotlight.png') });
    const seen = JSON.parse(readFileSync(join(profile, 'state.json'), 'utf8')).settings.whatsNewSeen;
    assert.equal(seen, version, 'not shown again for this version');
  });

  await check('session opens with the fixture screen', async () => {
    await win.waitForSelector('#shell-session-groups .shell-session', { timeout: 30000 });
    await win.locator('#shell-session-groups .shell-session', { hasText: 'Tools QA' }).click();
    await win.waitForFunction(() => [...document.querySelectorAll('.ck-term.show .xterm-rows')].some((r) => r.textContent.includes('FIXTURE_READY')), null, { timeout: 20000 });
    await win.waitForFunction(() => document.querySelector('#ck-header .ck-img-count')?.textContent === '1');
  });

  await check('a hyperlink Claude printed (OSC 8) opens in the browser on click, with no question in between', async () => {
    // xterm's own handler for these asks with window.confirm and then calls window.open — which this
    // app denies for every window, so the question appeared and nothing opened.
    await app.evaluate(({ shell }) => { globalThis.__opened = []; shell.openExternal = async (u) => { globalThis.__opened.push(u); }; });
    const asked = []; win.on('dialog', (d) => { asked.push(d.message()); void d.accept(); });
    const at = await win.evaluate(() => {
      const walker = document.createTreeWalker(document.querySelector('.ck-term.show .xterm-rows'), NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent.indexOf('OSC8LABEL');
        if (i < 0) continue;
        const range = document.createRange(); range.setStart(n, i + 2); range.setEnd(n, i + 5);
        const r = range.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
      return null;
    });
    assert.ok(at, 'the hyperlink label is on screen');
    await win.mouse.move(at.x - 3, at.y); await win.mouse.move(at.x, at.y);
    await win.waitForTimeout(300); // xterm resolves the link under the pointer asynchronously
    await win.mouse.click(at.x, at.y);
    await win.waitForTimeout(500);
    assert.deepEqual(await app.evaluate(() => globalThis.__opened), ['https://example.com/osc8-target?x=1']);
    assert.deepEqual(asked, [], 'no confirm dialog');
  });

  await check('Claude\'s own status shows in the header: working, needs approval, done', async () => {
    // The host answered the probe, so the agent reports.
    await waitTyped('\x1b]7501;?');
    const pill = win.locator('#ck-header .ck-status-pill');
    await win.waitForFunction(() => document.querySelector('#ck-header .ck-status-pill')?.textContent?.includes('작업 중 30%'));
    assert.match(await pill.textContent(), /테스트 실행 중/);
    await win.locator('.ck-term.show .xterm-screen').click();
    await win.keyboard.type('BLOCKME');
    await win.waitForFunction(() => document.querySelector('#ck-header .ck-status-pill.st-blocked')?.textContent?.includes('승인 필요'));
    await win.screenshot({ path: join(shots, '1-status-blocked.png') });
    await win.keyboard.type('DONEME');
    await win.waitForFunction(() => document.querySelector('#ck-header .ck-status-pill.st-done')?.textContent?.includes('로그인 버그를 고쳤습니다'));
    await win.screenshot({ path: join(shots, '1-status-done.png') });
  });

  await check('a quick reply from the menu is typed and sent', async () => {
    const button = win.locator('#ck-header button[aria-label="빠른 답장"]');
    // New since the last version the person ran: marked until it is used.
    assert.equal(await button.locator('.dd-new-dot').count(), 1, 'a NEW dot on the quick reply button');
    // Waiting for the person: the button says so.
    await win.waitForFunction(() => document.querySelector('#ck-header .ck-qr-btn')?.classList.contains('ready'), null, { timeout: 20000 });
    await button.click();
    await win.waitForSelector('.ck-qr-menu .ck-qr-item');
    assert.deepEqual(await win.locator('.ck-qr-item .ck-qr-text').allTextContents(), ['네 계속 진행해줘', '커밋해줘', '테스트 돌려서 결과 확인해줘', '변경한 내용 요약해줘']);
    await win.screenshot({ path: join(shots, '1-quick-replies.png') });
    await win.locator('.ck-qr-item').first().click();
    await waitTyped('네 계속 진행해줘\r');
    assert.equal(await win.locator('.ck-qr-menu').count(), 0, 'the menu closed');
    assert.equal(await win.locator('#ck-header .ck-qr-btn .dd-new-dot').count(), 0, 'the NEW dot went once it was used');
  });

  await check('Ctrl+Shift+<n> sends the n-th quick reply from the terminal', async () => {
    await win.locator('.ck-term.show .xterm-screen').click();
    await win.keyboard.press('Control+Shift+Digit2');
    await waitTyped('커밋해줘\r');
    assert.ok(!typed().includes('@'), 'Shift+2 itself never reached the agent');
  });

  await check('quick replies edited in Settings are the ones offered', async () => {
    await win.click('.rail-item[data-view="settings"]');
    const field = win.locator('#settings-form .set-quick-replies');
    await field.fill('배포 전 체크리스트 확인해줘\n로그 다시 봐줘');
    await field.blur();
    await win.waitForFunction(() => document.querySelector('#settings-form .set-quick-replies')?.closest('.set-row')?.querySelector('.set-save-status')?.textContent === '저장됨');
    const saved = JSON.parse(readFileSync(join(profile, 'state.json'), 'utf8')).settings.quickReplies;
    assert.deepEqual(saved, ['배포 전 체크리스트 확인해줘', '로그 다시 봐줘']);
    await win.locator('#shell-session-groups .shell-session', { hasText: 'Tools QA' }).click();
    await win.locator('#ck-header button[aria-label="빠른 답장"]').click();
    assert.deepEqual(await win.locator('.ck-qr-item .ck-qr-text').allTextContents(), ['배포 전 체크리스트 확인해줘', '로그 다시 봐줘']);
    await win.keyboard.press('Escape');
    await win.waitForSelector('.ck-qr-menu', { state: 'detached' });
  });

  await check('the timeline lists each prompt with when, the reply and its images, and jumps to it', async () => {
    await win.locator('#ck-header button[aria-label="타임라인 보기"]').click();
    await win.waitForFunction(() => document.querySelectorAll('.ck-timeline .ck-tl-item').length === 2);
    const items = await win.locator('.ck-tl-item .ck-tl-text').allTextContents();
    assert.deepEqual(items, ['로그인 화면 확인해줘', '다음 단계']);
    const replies = await win.locator('.ck-tl-item .ck-tl-reply').allTextContents();
    assert.deepEqual(replies, ['제출 버튼이 비활성 상태입니다.', '바탕화면도 확인했습니다.']);
    assert.equal(await win.locator('.ck-tl-item').first().locator('.ck-tl-images').textContent(), '1');
    assert.equal(await win.locator('.ck-tl-item.gone').count(), 0, 'both prompts are still on screen');
    // The terminal underneath kept its size: the panel floats over it.
    const cols = await win.evaluate(() => document.querySelector('.ck-term.show .xterm-rows > div')?.textContent.length ?? 0);
    await win.screenshot({ path: join(shots, '2-timeline.png') });
    await win.locator('.ck-tl-item .ck-tl-jump').first().click();
    await win.waitForFunction(() => document.querySelector('.ck-term.show .xterm-rows > div')?.textContent.includes('로그인 화면 확인해줘'));
    assert.ok((await topRow()).includes('로그인 화면 확인해줘'));
    assert.ok(cols > 0);
    await win.locator('.ck-tl-item .ck-tl-images').first().click();
    await win.waitForFunction(() => document.querySelector('.ck-img-context')?.textContent.includes('Submit button'));
  });

  await check('a screenshot marked up in the viewer goes back to the session with the marks on it', async () => {
    await win.locator('.ck-img-bar button[aria-label="표시하기"]').click();
    await win.waitForSelector('.ck-img-markup.on');
    const box = await win.locator('.ck-img-stage img').boundingBox();
    const from = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.3 };
    const to = { x: box.x + box.width * 0.6, y: box.y + box.height * 0.6 };
    await win.mouse.move(from.x, from.y); await win.mouse.down();
    await win.mouse.move(to.x, to.y, { steps: 6 }); await win.mouse.up();
    await win.locator('.ck-img-tools button[aria-label="화살표"]').click();
    await win.mouse.move(to.x + 60, to.y + 40); await win.mouse.down();
    await win.mouse.move(to.x + 5, to.y + 5, { steps: 6 }); await win.mouse.up();
    assert.equal(await win.locator('.ck-img-tools button[aria-label="되돌리기 (Ctrl+Z)"]').isDisabled(), false);
    await win.screenshot({ path: join(shots, '3-markup.png') });
    await win.locator('.ck-img-bar button[aria-label="표시한 이미지를 세션에 첨부"]').click();
    await win.waitForSelector('.ck-img-viewer', { state: 'detached' });
    await waitTyped('.png ');
    const path = /(\S+devdeck-paste-[0-9a-f-]+\.png)/.exec(typed())?.[1];
    assert.ok(path && existsSync(path), 'the marked-up image was written where the session can read it');
    // Red marks in the sent picture: count strongly red pixels (the bitmap is BGRA).
    const red = await app.evaluate(({ nativeImage }, p) => {
      const img = nativeImage.createFromPath(p); const b = img.toBitmap(); let n = 0;
      for (let i = 0; i < b.length; i += 4) if (b[i + 2] > 220 && b[i + 1] < 90 && b[i] < 90) n++;
      return n;
    }, path);
    assert.ok(red > 200, `the marks are in the sent image (${red} red pixels)`);
    rmSync(path, { force: true });
  });

  await check('a separate workspace: its own branch and folder, its changes in the header, and a clean-up that warns', async () => {
    const before = await win.locator('#shell-session-groups .shell-session').count();
    const agentsBefore = new Set(startedHelpers().map((h) => h.agent));
    await win.locator('#ck-header .ck-wt-new').click();
    await win.waitForFunction((n) => document.querySelectorAll('#shell-session-groups .shell-session').length === n + 1, before, { timeout: 20000 });
    await win.waitForSelector('#ck-header .ck-wt-pill');
    const wtDir = join(repo, '.claude', 'worktrees');
    const [name] = readdirSync(wtDir);
    const wt = join(wtDir, name);
    assert.equal(execFileSync('git', ['-C', wt, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim(), 'devdeck/' + name);
    // The project itself does not see the workspace as a change.
    assert.equal(execFileSync('git', ['-C', repo, 'status', '--porcelain'], { encoding: 'utf8' }).trim(), '');
    // Work done in the workspace shows up in its header.
    writeFileSync(join(wt, 'feature.txt'), 'new work\n');
    await win.locator('#shell-session-groups .shell-session', { hasText: 'Tools QA' }).click();
    await win.locator('#shell-session-groups .shell-session', { hasText: name }).click();
    await win.waitForFunction(() => document.querySelector('#ck-header .ck-wt-pill')?.textContent?.includes('파일 1 '), null, { timeout: 15000 });
    await win.screenshot({ path: join(shots, '4-workspace.png') });
    // The workspace's agent is up, helper and all, before its session is closed: a clean-up that only
    // ever meets a shell still starting says nothing about closing a session that is running. (On a
    // slow runner the clean-up used to get there first.)
    for (const until = Date.now() + 30000; Date.now() < until;) {
      workspaceAgent = startedHelpers().find((h) => !agentsBefore.has(h.agent)) ?? null;
      if (workspaceAgent) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(workspaceAgent, 'the workspace session started its agent');
    // Cleaning up says what would be lost before anything is.
    await win.locator('#ck-header .ck-wt-clean').click();
    await win.waitForSelector('.ck-confirm-msg');
    const confirmText = await win.locator('.ck-confirm-msg').textContent();
    assert.match(confirmText, /커밋하지 않은 변경 1개/);
    assert.doesNotMatch(confirmText, /커밋 0개/, 'nothing that is not there is mentioned');
    await win.screenshot({ path: join(shots, '4-workspace-cleanup.png') });
    await win.locator('.ck-confirm-ok').click();
    for (const until = Date.now() + 15000; existsSync(wt) && Date.now() < until;) await new Promise((r) => setTimeout(r, 250));
    // When it is not, say what the app said and whether it is still there to ask: a refusal
    // ("running", git's own error) and a main process that died look the same from the folder.
    const why = existsSync(wt) ? await Promise.race([
      win.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ')).catch((e) => 'window: ' + e.message),
      new Promise((r) => setTimeout(() => r('window did not answer in 5 s'), 5000)),
    ]) : '';
    assert.equal(existsSync(wt), false, `the workspace folder is gone (app said: ${why}; main exit code: ${app.process().exitCode})`);
    assert.equal(execFileSync('git', ['-C', repo, 'branch', '--list', 'devdeck/' + name], { encoding: 'utf8' }).trim(), '', 'and its branch');
  });

  await check('closing a session ends what it had started hidden and detached, too', async () => {
    // The clean-up above closed the workspace's session. Its agent is gone either way — node-pty ends
    // what is attached to the console. The helper is what only the tree kill reaches, and the tree
    // kill needs the shell's real pid: 1.50.2 read it before node-pty knew it, and aimed at pid 0.
    assert.ok(workspaceAgent, 'the workspace check ran and found its agent');
    const { agent, helper } = workspaceAgent;
    const seen = () => JSON.stringify({ agent, agentAlive: alive(agent), helper, helperAlive: alive(helper) });
    for (const until = Date.now() + 10000; (alive(agent) || alive(helper)) && Date.now() < until;) await new Promise((r) => setTimeout(r, 250));
    assert.equal(alive(agent), false, "the closed session's agent has ended: " + seen());
    assert.equal(alive(helper), false, 'no helper outlives the session that started it: ' + seen());
  });

  await check('Claude\'s own background sessions are listed, the waiting one marked, and open by attaching', async () => {
    const row = win.locator('#shell-session-groups .group-background .shell-session', { hasText: '백그라운드 QA 작업' });
    await row.waitFor({ timeout: 45000 });
    assert.match(await win.locator('#shell-session-groups .group-background').textContent(), /Claude 백그라운드 세션/);
    assert.match(await row.textContent(), /응답 대기/);
    await win.screenshot({ path: join(shots, '5-background.png') });
    await row.click();
    // The tile is that session, started by attaching to it (the fixture's own output scrolls past).
    await win.waitForFunction(() => document.querySelector('#ck-header .title')?.textContent?.includes('백그라운드 QA 작업'), null, { timeout: 20000 });
    const log = readFileSync(join(profile, 'devdeck.log'), 'utf8');
    assert.match(log, /conversation=0a1b2c3d-1111-4222-8333-944455556666 .*cmd=claude attach 0a1b2c3d/);
    // Open in a tile now, so it is no longer listed as a background session here.
    await win.waitForFunction(() => !document.querySelector('#shell-session-groups .group-background'), null, { timeout: 10000 });
  });

  await check('a document sent from another machine lands in the temp directory under its own name', async () => {
    const landed = await win.evaluate(() => window.devdeck.cockpit.receiveFile('build.log', btoa('step 1 ok\nstep 2 failed\n')));
    assert.match(landed, /devdeck-file-[0-9a-f-]{36}-build\.log$/);
    assert.equal(readFileSync(landed, 'utf8'), 'step 1 ok\nstep 2 failed\n');
    assert.equal(await win.evaluate(() => window.devdeck.cockpit.receiveFile('run.ps1', btoa('Remove-Item'))), null);
    rmSync(landed, { force: true });
  });

  assert.deepEqual(errors, [], 'no renderer errors');
} catch (e) {
  console.log('FAIL', e?.message ?? e);
  failed = true;
  try { const w = await app.firstWindow(); await w.screenshot({ path: join(shots, 'failure.png') }); } catch { /* window gone */ }
} finally {
  await closeElectron(app).catch((e) => { if (failed) console.log('and on the way out:', e?.message ?? e); });
  for (const f of existsSync(helpers) ? readdirSync(helpers) : []) { try { process.kill(Number(readFileSync(join(helpers, f), 'utf8'))); } catch { /* already gone, as it should be */ } }
}
if (failed) process.exitCode = 1;
