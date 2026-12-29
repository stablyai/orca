// which "user is away" state lets Orca start its own move: hidden, minimized, visible without input, or hidden with a high idle time. The answers Orca gets are written down, not changed (only `idle` replaces the idle time, as the control)
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { terminal } from './bridge-drop.mjs'
import { asPrerelease, moveRecords } from './released.mjs'
import { verdict } from './mv.mjs'
const { step, log, js, sleep } = q, D = 'qarun', J = (x, n = 1500) => String(JSON.stringify(x)).slice(0, n), up = () => q.running().split(',').includes(D), W = 'away', U = (n) => `\\\\wsl.localhost\\${D}\\home\\u\\${W}\\${n}`, H = (n) => `/home/u/${W}/${n}`, TRACE = join(q.out, 'trace-away.jsonl')
/** one real mouse move by a pixel and back; gives the idle seconds that Windows reports afterwards */
const mouse = () => q.ps(`Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(uint f,int x,int y,uint d,System.UIntPtr e);'; [W.U]::mouse_event(1,1,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 200; [W.U]::mouse_event(1,-1,0,0,[UIntPtr]::Zero); 'moved'`).trim()
const SPY = `const e=require('electron');if(globalThis.__aw)return 'there';const A=globalThis.__aw={calls:[],resume:[],errors:0};const own=()=>{const s=new Error().stack||'';return /wslMoveUserPresence|wslMovePresenceFrom/.test(s)};const pm=e.powerMonitor,idle=pm.getSystemIdleTime.bind(pm);pm.getSystemIdleTime=(...a)=>{const v=FAKE??idle(...a);if(own())A.calls.push([Date.now(),'idle',v]);return v};const wrap=(w)=>{for(const k of ['isVisible','isMinimized','isDestroyed']){const f=w[k].bind(w);w[k]=(...a)=>{const v=f(...a);if(own())A.calls.push([Date.now(),k,v]);return v}}};for(const w of e.BrowserWindow.getAllWindows())wrap(w);e.app.on('browser-window-created',(_,w)=>wrap(w));pm.on('resume',()=>A.resume.push(Date.now()));pm.on('suspend',()=>A.resume.push(-Date.now()));return 'on'`
export async function run(mode, minutes = 22) {
  try {
    app(); asPrerelease(); log('stand-in agent ' + q.buildAgent()); q.hold(D); log(q.guest(D, 'guest-811.sh', W, 'unusedaway', '', '').slice(0, 200)); await step('start app', () => q.startApp(W, { ORCA_WSL_MOVE_AUTO: '0' })); await step('settings', q.basics)
    const ok = await step('project with a chat', () => q.addProject(U('ok'), 'git')); await q.openWorkspace(ok.id); log('chat ' + J(await q.newChat('turn-1 kept'), 300)); await step('project with a terminal', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: U('cw') })); await openIt(U('cw')); await terminal(); log('host ' + J(await q.addHost(D), 400)); await openIt(U('cw')); log('WSL hosts on ' + await js('return g().settings.experimentalWslHosts')); await step('quit', () => q.quitApp())
    // WSL hosts stay on over the restart; the window's state and the watching are in place as soon as the page is there, before Orca's first look at its hosts
    let t0 = 0; const at = (t) => `+${Math.round((t - t0) / 1000)} s`, win = (what) => q.mainJs(`const w=require('electron').BrowserWindow.getAllWindows()[0];${what}return [w.isVisible(),w.isMinimized(),w.isFocused()]`)
    globalThis.PAGE_UP = async () => { t0 = Date.now(); log('watching what the presence check reads: ' + await q.mainJs(SPY.replace('FAKE', mode === 'idle' ? '9999' : 'null'))); if (mode === 'visible' || mode === 'minimized') { await win('w.show();'); if (mode === 'minimized') { await sleep(800); await win('w.minimize();') } } log(`MODE ${mode}: visible, minimized, focused ${J(await win(''))}; this is second 0`) }
    log('mouse ' + mouse()); await step('start again, automatic moves allowed', () => q.startApp(W, { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on', QA_PRELOAD: join(q.here, 'trace-wsl.cjs'), QA_TRACE: TRACE })); globalThis.PAGE_UP = null; if (!t0) throw new Error('SETUP: the watching did not start'); log(`window now ${J(await win(''))}, WSL hosts ${await js('return g().settings.experimentalWslHosts')}`)
    let seen = 0, rec = '', next = 0, moved = null; const checks = []
    while (Date.now() - t0 < minutes * 60000) {
      const a = await q.mainJs('return globalThis.__aw').catch(() => null); if (a) { const fresh = a.calls.slice(seen); seen = a.calls.length; for (const c of fresh) { if (!checks.length || c[0] - checks.at(-1).t > 1500) checks.push({ t: c[0], reads: [] }); checks.at(-1).reads.push([c[1], c[2]]) } if (fresh.length) log(`PRESENCE READ ${at(checks.at(-1).t)}: ${J(checks.at(-1).reads, 600)}; resume events ${J(a.resume.map((x) => x > 0 ? at(x) : 'sleep ' + at(-x)))}`) }
      const r = moveRecords(W); if (r !== rec) { rec = r; log(`RECORD ${at(Date.now())} ${r.slice(0, 700)}`) }
      if (Date.now() - t0 >= next) { next += 60000; log(`MINUTE ${at(Date.now())} idle ${await q.mainJs('return require("electron").powerMonitor.getSystemIdleTime()').catch(String)} window ${J(await win('').catch(String))} distro ${up()} host ${J(await js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.distro,x.state])`).catch(String))}`); if (/hidden|minimized/.test(mode)) mouse() }
      const p = await js(`return Object.values(g().worktreesByRepo).flat().map(w=>w.path)`).catch(() => null); if (p?.includes(H('cw')) && p.includes(H('ok'))) { moved = Math.round((Date.now() - t0) / 1000); break }
      await sleep(2000)
    }
    await q.shot('away-end'); const T = existsSync(TRACE) ? readFileSync(TRACE, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } }).filter((c) => c.t >= t0 && !/loaded|exit/.test(c.k)) : []; log(`CALLS that reach a distro, first 60 of ${T.length}:\n` + T.slice(0, 60).map((c) => `  ${at(c.t)} ${c.k} ${String(c.a).slice(0, 160)}`).join('\n'))
    log(`CHECKS ${mode}: ${J(checks.map((c) => [at(c.t), c.reads]), 6000)}`); verdict(`${mode}: Orca starts its own move`, moved !== null, { secondsAfterTheStart: moved, presenceChecks: checks.length, watchedMinutes: Math.round((Date.now() - t0) / 60000) })
  } catch (e) { log('THREW ' + e.stack); await q.shot('threw').catch(() => '') } await q.killApp().catch(() => ''); process.exit(0)
}
