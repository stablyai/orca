// #82693: what Settings and the offline project say after moves that Orca started kept failing. The move record is SEEDED (written into the test profile while Orca is closed), it is not the result of real failures
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { asPrerelease } from './released.mjs'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const { step, log, js, guest } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, ON = { ORCA_QA_WSL_BRIDGE_OFFLINE: 'on', ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' } /* without Stage 2 Orca drops such a wait when it reads the record */, short = (x, n = 3000) => JSON.stringify(x)?.slice(0, n)
const NAME = 'wsl-move-orchestrator.json', stores = (tag) => q.stateFiles(tag).filter((f) => f.endsWith(NAME)), read = (tag) => stores(tag).map((f) => readFileSync(f, 'utf8').replace(/\s+/g, ' ').slice(0, 900))
const seed = (tag, version, state) => { const f = stores(tag)[0] ?? join(q.dataDir(tag), 'orca-dev', NAME); const was = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : { version: 1, distros: {} }, k = Object.keys(was.distros).find((k) => /qarun/i.test(k)) ?? 'qarun'; delete was.holdDistrosOnceListed; was.distros[k] = { distro: 'qarun', state, attempts: 0, appVersion: version, updatedAt: Date.now(), answer: null }; writeFileSync(f, JSON.stringify(was)); log(`SEEDED ${short(was)}`) }
const settings = async (name) => { const r = await js(`g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(5000);const s=document.querySelector('[data-settings-section="wsl-hosts"]');s?.scrollIntoView({block:'start'});await zz(500);return {line:[...document.querySelectorAll('[data-testid=wsl-move-orchestrator-status]')].map(e=>e.innerText.replace(/\\n+/g,' | ')),section:s?.innerText.replace(/\\n+/g,' | '),buttons:[...(s?.querySelectorAll('button')||[])].map(b=>b.innerText.trim()).filter(Boolean)}`); await q.shot(name + '-settings'); return r }
const offline = async (name) => { await q.leaveSettings(); await js(`g().setActiveView('terminal');await zz(1500);return 1`); const n = await js(`return [...document.querySelectorAll('[data-repo-wsl-bridge-offline]')].filter(e=>e.getClientRects().length).map(e=>e.getAttribute('aria-label'))`); const c = await q.click(q.rect(`[...document.querySelectorAll('[data-repo-wsl-bridge-offline]')].find(e=>e.getClientRects().length)`)); await q.sleep(2000); const r = await js(`return [...document.querySelectorAll('[role=menu]')].map(e=>e.innerText.replace(/\\n+/g,' | '))`); await q.shot(name + '-offline-menu'); await q.esc(); return { marks: n, clicked: c, menu: r } }
export async function run(only) {
  app(); asPrerelease(); const id = Date.now().toString(36).slice(-4), w = 'f' + id, tag = 'ft' + id, P = `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw`, later = () => Date.now() + 5 * 3600e3
  const fail = (retries) => ({ kind: 'backoff', nextAttemptAt: later(), reason: 'wsl_move_host_unavailable', retries, error: 'The WSL server did not start within 30 seconds.' })
  const changed = { kind: 'backoff', nextAttemptAt: later(), reason: 'wsl_move_scope_changed', retries: 3 }
  try {
    q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics)
    const repo = await step('project', () => js(`const r=await g().addRepoPath(A.P,'git');await zz(3000);return [r.id,r.path]`, { P })); await step('add host', () => q.addHost('qarun'), 300); const version = await q.mainJs(`return require('electron').app.getVersion()`); log('version ' + version); await q.sleep(5000)
    const cases = [['1 repeated failure', fail(3), true], ['3 single failure', fail(1), true], ['4 too much saved state', { kind: 'parked', reason: 'manifest-too-large' }, true], ['5 unsaved text not kept', { ...changed, detail: 'unsaved-text-not-kept' }, true], ['6 changed, no detail', changed, true], ['2 nothing left to move', fail(3), false]]
    for (const [name, state, project] of cases.filter((c) => !only || c[0].startsWith(only))) {
      const n = `${tag}-${name.replace(/\W+/g, '-')}`; if (!project) { log('project removed from Orca ' + short(await js(`const e=await g().removeProject(A.id,{hostId:'local'}).then(()=>'ok',String);await zz(3000);return [e,g().repos.map(r=>r.path)]`, { id: repo[0] }).catch(String))) }
      await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await q.sleep(2000); seed(tag, version, state); await step('start, projects offline', () => q.startApp(tag, ON)); await q.sleep(15000); log('record after the start ' + short(read(tag)))
      log(`CASE ${name}: projects ${short(await js(`return g().repos.map(r=>[r.path,r.executionHostId||'local'])`))}, host ${short(await js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.distro,x.state])`))}`)
      log('what the window was told ' + short(await js(`return await window.api.wslMove.listOrchestrator()`).catch(String))); if (!project && (await js(`return g().repos.some(r=>r.path.includes('qarun'))`))) { log('SETUP: the project is still listed, case not run'); continue }
      log(`RESULT ${name}, Settings: ${short(await settings(n))}`); log(`RESULT ${name}, offline project: ${short(await offline(n))}`); log('record at the end ' + short(read(tag)))
    }
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } try { await q.killApp() } catch {} process.exit(0)
}
