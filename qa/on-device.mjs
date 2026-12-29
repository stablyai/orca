// #91859: `orca browser tab create --on-this-device` in a workspace that was moved to a WSL host
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { terminal } from './bridge-drop.mjs'
import { bash } from './account-switch.mjs'
import { cases, verdict } from './mv.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
const { step, log, js, sleep } = q, J = (x, n = 1500) => (JSON.stringify(x) ?? 'undefined').slice(0, n), D = 'qarun', w = 'w91859', tag = 'odv', up = () => q.running().split(',').includes(D), CLI = join(q.root, 'out', 'cli', 'index.js')
export async function run() {
  app(); q.hold(D); let server = null
  await cases(['tab on this device', async () => {
    log(q.guest(D, 'guest-811.sh', w, 'unused' + w, '', '')); const env = {}; for (const [k, v] of Object.entries(process.env)) if (!/^(ORCA_|GITHUB_|ACTIONS_|RUNNER_|QA_|GH_|NODE_OPTIONS$)/i.test(k)) env[k] = v
    server = spawn('node', [join(q.here, 'on-device', 'server.mjs')], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); process.on('exit', () => server.kill()); const port = Number(String(await new Promise((r) => server.stdout.once('data', r))).trim()), url = `http://localhost:${port}/`
    log(`server on Windows ${url}: ` + q.sh('curl.exe', ['--noproxy', '*', '-m', '5', '-sS', url], 15000)); log('the same address inside the distro: ' + bash('u', `curl -m 5 -sS ${url} 2>&1; echo exit $?`))
    const orca = (...a) => { const r = spawnSync('node', [CLI, ...a, '--json'], { encoding: 'utf8', timeout: 90000, windowsHide: true, env, cwd: q.tmp }); let j = null; try { j = JSON.parse(r.stdout) } catch {} return { code: r.status, j, text: `${r.stdout}${r.stderr}`.replace(/\s+/g, ' ').trim() } }
    const pages = () => js(`return Object.entries(g().browserPagesByWorkspace||{}).flatMap(([k,v])=>v.map(p=>({id:p.id,url:p.url,worktreeId:p.worktreeId,env:p.browserRuntimeEnvironmentId??null,error:p.loadError??null})))`)
    await step('start app', () => q.startApp(tag, { ORCA_WSL_MOVE_AUTO: '0' })); await step('settings', q.basics); env.ORCA_USER_DATA_PATH = await q.mainJs(`return require('electron').app.getPath('userData')`)
    await step('project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return g().worktreesByRepo[r.id].map(x=>x.path)`, { p: `\\\\wsl.localhost\\${D}\\home\\u\\${w}\\cw` }))
    await js(`const r=await g().addRepoPath(A.p+'\\\\in','git');await zz(3000);await g().createProjectGroup('grp','local');await zz(1500);const p=g().projectGroups.find(x=>x.name==='grp');await g().moveProjectToGroup(g().repos.find(x=>x.id===r.id),p.id);await zz(1000);await window.api.folderWorkspaces.create({projectGroupId:p.id,name:'fwx',folderPath:A.p});await zz(3000);return 1`, { p: `\\\\wsl.localhost\\${D}\\home\\u\\${w}\\grp` })
    const facts = () => js(`const n=p=>p.replaceAll('\\\\','/'),x=Object.values(g().worktreesByRepo).flat().find(x=>n(x.path).endsWith('/'+A.w+'/cw'));return x&&{id:x.id,path:x.path,hostId:x.hostId??null,instanceId:x.instanceId??null,identity:x.identity?.key??null,active:g().activeWorktreeId}`, { w }), before = await facts(); log('before the move ' + J(before))
    await step('add host', () => q.addHost(D), 300); await step('move', () => q.moveAll(D), 2500); await q.leaveSettings(); await sleep(6000); log('moved ' + J(await q.moved(), 1200)); const row = () => q.click(q.rect(`(()=>{const n=p=>p.replaceAll('\\\\','/'),w=Object.values(g().worktreesByRepo).flat().find(x=>n(x.path).endsWith('/${w}/cw'));return [...document.querySelectorAll('[data-worktree-id]')].find(e=>e.dataset.worktreeId===w?.id&&!e.closest('[data-tab-group-body-id]')&&e.getClientRects().length)})()`))
    log('click ' + await row()); await sleep(6000); const now = await facts(), folder = await js(`return g().folderWorkspaces.map(f=>[f.id,f.name,f.folderPath,f.executionHostId??null])`), fid = folder.find((f) => f[1] === 'fwx')?.[0], inner = before?.instanceId ?? before?.identity?.split(':').at(-1); log('after the move ' + J(now) + ' folders ' + J(folder)); if (!/^runtime:/.test(now?.hostId ?? '') || !inner || !fid) throw new Error('SETUP: no moved workspace, no inner id or no folder workspace')
    if (now.active !== now.id) throw new Error('SETUP: the moved workspace is not on screen')
    const old = `identity:wt2:local:${inner}`, fresh = `identity:wt2:${encodeURIComponent(now.hostId)}:${inner}`, FW = `folder:${String(fid).replace(/^folder:/, '')}`; log(`old ${old} new ${fresh}`)
    const forms = [['1 no --worktree', null, now.id], ['2 id:<new id>', `id:${now.id}`, now.id], ['2 path:/home/...', `path:${now.path}`, now.id], ['2 the bare old identity', old, now.id], ['2 the new identity', fresh, now.id], ['3 folder:<id>', FW, FW]]
    const open = (sel, flag) => orca('browser', 'tab', 'create', '--url', url, ...(sel ? ['--worktree', sel] : []), ...(flag ? ['--on-this-device'] : []))
    for (const [name, sel, want] of forms) {
      const r = open(sel, true), id = r.j?.result?.browserPageId; if (!id) { verdict(`${name}, with the flag: opens`, false, r.text.slice(0, 700)); continue }
      await sleep(5000); const shows = orca('browser', 'eval', '--page', id, '--expression', 'document.URL + " " + document.title').text, p = (await pages()).find((x) => x.id === id); await q.shot('odv-' + name.replace(/\W+/g, '-'))
      verdict(`${name}, with the flag: opens in the right workspace`, p?.worktreeId === want, { page: p, want }); verdict(`${name}, with the flag: the page comes from Windows`, /served-by-win32/.test(shows), shows.slice(0, 400)); log('close ' + orca('browser', 'tab', 'close', '--page', id).text.slice(0, 160))
    }
    for (const [name, sel] of forms) { const r = open(sel, false), id = r.j?.result?.browserPageId; log(`4 ${name}, without the flag: ${id ? 'TAB ' + J((await pages()).find((x) => x.id === id)) : 'REFUSED'} | ${r.text.slice(0, 600)}`); if (!/folder/.test(name)) verdict(`4 ${name}, without the flag: refused${sel ? '' : ', the text names the flag'}`, !id && r.code !== 0 && (!!sel || /--on-this-device/.test(r.text)), r.text.slice(0, 500)); if (id) log('close ' + orca('browser', 'tab', 'close', '--page', id).text.slice(0, 160)) }
    log('click ' + await row()); await sleep(3000); await js(`const t=g().createTab(g().activeWorktreeId);g().setActiveTab?.(t?.id??t);await zz(12000);return 1`); await terminal(); const n0 = (await pages()).length
    await q.type(`(uname -s; for c in orca orca-dev; do command -v $c && { $c browser tab create --url ${url} --on-this-device --json; echo "exit $?"; $c worktree current --json | head -c 300; }; done) > ~/qa-in.txt 2>&1; echo end >> ~/qa-in.txt`); const k = await q.win(); await k.press('Enter', 13); k.close(); let inside = ''; for (let i = 0; i < 20 && !/\nend/.test(inside); i++) { await sleep(3000); inside = bash('u', 'cat ~/qa-in.txt 2>&1') } await q.shot('odv-6'); log('6 in the distro ' + J(inside, 2500))
    const had = /^Linux/.test(inside) && /orca/.test(inside) && /exit \d/.test(inside); verdict('6 run in the terminal in the distro, with the flag: refused', had ? !/exit 0/.test(inside) && (await pages()).length === n0 : null, had ? inside.slice(0, 700) : 'SETUP: no orca command in that terminal, or it did not finish')
    log('Home first ' + await q.click(q.rect(`[...document.querySelectorAll('[data-worktree-id]')].find(e=>e.dataset.worktreeId.replaceAll('\\\\','/').endsWith('/projects/Home')&&!e.closest('[data-tab-group-body-id]')&&e.getClientRects().length)`))); await sleep(3000)
    for (let i = 0; i < 3; i++) { q.wsl('--terminate', D); await sleep(12000); if (!up()) break } const quiet = async (ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (up()) return Date.now() - t; await sleep(700) } return null }
    if (await quiet(30000) !== null) { verdict('5', null, 'SETUP: the distro does not stay stopped before the command'); return } log('hosts ' + J(await js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.distro,x.state])`)))
    for (const [name, sel] of forms.slice(1)) { const r = open(sel, true); verdict(`5 distro stopped, ${name}: refused, says that the WSL host is not running`, r.code !== 0 && !r.j?.result?.browserPageId && /WSL host is not running/.test(r.text), r.text.slice(0, 400)) }
    const woke = await quiet(75000); await q.shot('odv-5'); verdict('5 the distro is still stopped 75 s later', woke === null, { startedAfterMs: woke })
  }]).finally(() => server?.kill()); await q.quitApp().catch(() => ''); await q.killApp().catch(() => '')
}
