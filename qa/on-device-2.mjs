// #91859 @47c411e8: `orca browser tab create --on-this-device` from a WSL shell, from a Windows shell in a distro folder, with a trailing slash, and from inside another workspace
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { terminal } from './bridge-drop.mjs'
import { bash } from './account-switch.mjs'
import { cases, verdict } from './mv.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const { step, log, js, sleep } = q, J = (x, n = 1500) => (JSON.stringify(x) ?? 'undefined').slice(0, n), D = 'qarun', w = 'w91859b', tag = 'od2', CLI = join(q.root, 'out', 'cli', 'index.js'), WIN = 'C:\\qaod2\\winp', UNC = `\\\\wsl.localhost\\${D}\\home\\u\\${w}\\cw`
export async function run() {
  app(); q.hold(D); let server = null
  await cases(['tab on this device, four points', async () => {
    log(q.guest(D, 'guest-811.sh', w, 'unused' + w, '', '')); const env = {}; for (const [k, v] of Object.entries(process.env)) if (!/^(ORCA_|GITHUB_|ACTIONS_|RUNNER_|QA_|GH_|NODE_OPTIONS$)/i.test(k)) env[k] = v
    mkdirSync(WIN, { recursive: true }); writeFileSync(join(WIN, 'a.txt'), 'x\n'); for (const a of [['init', '-q', '-b', 'main'], ['add', '.'], ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', 'x']]) spawnSync('git', a, { cwd: WIN, env, windowsHide: true })
    server = spawn('node', [join(q.here, 'on-device', 'server.mjs')], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); process.on('exit', () => server.kill()); const url = `http://localhost:${Number(String(await new Promise((r) => server.stdout.once('data', r))).trim())}/`; log('server on Windows ' + url)
    const pages = () => js(`return Object.entries(g().browserPagesByWorkspace||{}).flatMap(([k,v])=>v.map(p=>({id:p.id,url:p.url,worktreeId:p.worktreeId,env:p.browserRuntimeEnvironmentId??null,error:p.loadError??null})))`)
    /** the command from PowerShell standing in `cwd`, as a user would run it */
    const from = (cwd, ...a) => { const qs = (s) => `'${String(s).replaceAll("'", "''")}'`, r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `Set-Location -LiteralPath ${qs(cwd)}; Write-Output ('CWD ' + (Get-Location).ProviderPath); & node ${[CLI, ...a, '--json'].map(qs).join(' ')}; exit $LASTEXITCODE`], { encoding: 'utf8', timeout: 90000, windowsHide: true, env, cwd: q.tmp }); let j = null; try { j = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))) } catch {} return { code: r.status, cwd: r.stdout?.match(/CWD (.*)/)?.[1]?.trim(), j, text: `${r.stdout}${r.stderr}`.replace(/\s+/g, ' ').trim() } }
    const open = async (name, cwd, want, sel) => {
      const active = await js('return g().activeWorktreeId'), r = from(cwd, 'browser', 'tab', 'create', '--url', url, ...(sel ? ['--worktree', sel] : []), '--on-this-device'), id = r.j?.result?.browserPageId; if (!id) { verdict(`${name}: opens`, false, { cwd: r.cwd, sel, onScreen: active, answer: r.text.slice(0, 700) }); return }
      await sleep(5000); const shows = from(q.tmp, 'browser', 'eval', '--page', id, '--expression', 'document.URL+String.fromCharCode(32)+document.title').text, p = (await pages()).find((x) => x.id === id); await q.shot('od2-' + name.replace(/\W+/g, '-'))
      verdict(`${name}: opens in the right workspace`, p?.worktreeId === want, { page: p, want, sel, cwd: r.cwd, onScreen: active }); verdict(`${name}: the page comes from Windows`, /served-by-win32/.test(shows), shows.slice(0, 300)); if (!sel) log(`the folder's workspace as the command sees it: ${from(cwd, 'worktree', 'current').text.slice(0, 500)}`); log('close ' + from(q.tmp, 'browser', 'tab', 'close', '--page', id).text.slice(0, 160))
    }
    await step('start app', () => q.startApp(tag, { ORCA_WSL_MOVE_AUTO: '0' })); await step('settings', q.basics); env.ORCA_USER_DATA_PATH = await q.mainJs(`return require('electron').app.getPath('userData')`)
    for (const p of [UNC, WIN]) await step('project ' + p, () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return g().worktreesByRepo[r.id].map(x=>x.path)`, { p }))
    const find = (end) => js(`const n=p=>p.replaceAll('\\\\','/'),x=Object.values(g().worktreesByRepo).flat().find(x=>n(x.path).endsWith(A.end));return x&&{id:x.id,path:x.path,hostId:x.hostId??null}`, { end }), row = async (id) => { const c = await q.click(q.rect(`[...document.querySelectorAll('[data-worktree-id]')].find(e=>e.dataset.worktreeId===${JSON.stringify(id)}&&!e.closest('[data-tab-group-body-id]')&&e.getClientRects().length)`)); await sleep(6000); const on = await js('return g().activeWorktreeId'); log(`click ${c}, on screen ${on}`); if (on !== id) throw new Error('SETUP: not on screen ' + id) }
    const wsl0 = await find(`/${w}/cw`), win = await find('/qaod2/winp'); log('before the move ' + J({ wsl0, win })); if (!wsl0 || !win) throw new Error('SETUP: a project is missing')
    // 1: a WSL shell of a project still on the desktop
    await row(wsl0.id); await js(`const t=g().createTab(g().activeWorktreeId);g().setActiveTab?.(t?.id??t);await zz(12000);return 1`); await terminal(); const n0 = (await pages()).length
    await q.type(`(uname -s; for c in orca orca-dev; do command -v $c && { $c browser tab create --url ${url} --on-this-device; echo "exit $?"; $c worktree current --json | head -c 300; }; done) > ~/qa-od2.txt 2>&1; echo end >> ~/qa-od2.txt`); const k = await q.win(); await k.press('Enter', 13); k.close(); let inside = ''; for (let i = 0; i < 30 && !/\nend/.test(inside); i++) { await sleep(3000); inside = bash('u', 'cat ~/qa-od2.txt 2>&1') } await q.shot('od2-1'); log('1 in the WSL shell ' + J(inside, 2500))
    const had = /^Linux/.test(inside) && /exit \d/.test(inside); verdict('1 WSL shell of an unmoved project: refused', had ? !/exit 0/.test(inside) && (await pages()).length === n0 : null, had ? inside.slice(0, 700) : 'SETUP: no orca command in that terminal, or it did not finish'); verdict('1 WSL shell of an unmoved project: says to use a Windows shell', had ? /Run the command from a Windows shell\./.test(inside.replace(/\s+/g, ' ')) : null, inside.slice(0, 500))
    // 2: PowerShell in \\wsl.localhost, project not moved; then with the other project on screen
    await open('2 PowerShell in the distro folder, unmoved', UNC, wsl0.id); await row(win.id); await open('4 PowerShell in the unmoved WSL project, Windows project on screen', UNC, wsl0.id)
    await step('add host', () => q.addHost(D), 300); await step('move', () => q.moveAll(D), 2500); await q.leaveSettings(); await sleep(6000); const now = await find(`/${w}/cw`); log('after the move ' + J(now)); if (!/^runtime:/.test(now?.hostId ?? '')) throw new Error('SETUP: not moved')
    await row(now.id); await open('2 PowerShell in the distro folder, moved', UNC, now.id); await open('3 path with a trailing slash', q.tmp, now.id, `path:${now.path}/`); await open('3 path without the slash', q.tmp, now.id, `path:${now.path}`); await open('3 old Windows path with a trailing backslash', q.tmp, now.id, `path:${wsl0.path}\\`); await open('5 old id after the move', q.tmp, now.id, `id:${wsl0.id}`)
    await open('4 PowerShell in the Windows project, moved project on screen', WIN, win.id); await row(win.id); await open('4 PowerShell in the moved project, Windows project on screen', UNC, now.id)
  }]).finally(() => server?.kill()); await q.quitApp().catch(() => ''); await q.killApp().catch(() => '')
}
