// #84182: the distro of a WSL host is unregistered and imported again under its name. Only a throwaway distro on a runner. No agent
import { readFileSync } from 'node:fs'
import { cases, verdict } from './mv.mjs'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { hostProject } from './bridge-drop.mjs'
const { log, js, sleep, step } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 1800) => JSON.stringify(x)?.slice(0, n), tag = 'repl'
const inside = (c) => q.wsl('-d', 'qarun', '-u', 'u', '--exec', 'bash', '-c', c).trim()
const where = () => q.ps("Get-ChildItem HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss | Get-ItemProperty | ? DistributionName -eq 'qarun' | % { $_.PSChildName + ' ' + $_.BasePath }")
const export_ = (t, f) => { log(`${t}: ` + (q.sh('wsl.exe', ['--export', 'qarun', f], 900000) || 'exported')); q.hold('qarun') }
let n = 0
function replace(tar, t) {
  if (!process.env.GITHUB_ACTIONS) throw new Error('only on a runner'); const at = where(); if (!at.toLowerCase().includes(`${q.tmp}\\wsl\\qarun`.toLowerCase()) || at.includes('\n')) throw new Error('SETUP: unexpected BasePath, nothing removed ' + at)
  log(`replaced by ${t}, was ${at}; ` + [q.wsl('--terminate', 'qarun'), q.wsl('--unregister', 'qarun'), q.sh('wsl.exe', ['--import', 'qarun', `${q.tmp}\\wsl\\qarun-r${++n}`, tar, '--version', '2'], 900000)].join(' ; ')); log('now ' + where()); q.hold('qarun'); log('in the new distro ' + state())
}
/** what Orca put into the distro, and its server process */
const state = () => inside(`ls -d ~/.orca ~/.orca-remote 2>/dev/null | tr '\\n' ' '; echo "server=$(ps -eo args | grep -c '[o]rcad')"; id -un`).replace(/\n/g, ' ')
const host = () => js(`const e=(await window.api.runtimeEnvironments.list()).find(x=>x.id==='wsl:qarun');return {listed:!!e,states:(await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.distro,x.state,x.detail])}`).catch(String)
const said = () => js(`return [...new Set(document.body.innerText.split('\\n').filter(x=>/was replaced|imported again|No Linux user|key|Connect for it|couldn.t check/i.test(x)))].slice(0,6)`).catch(String)
const REPLACED = /was replaced, restored or imported again since Orca last used it/
const row = () => js(`g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(3500);const s=document.querySelector('[data-settings-section="wsl-hosts"]');return [s?.innerText.replace(/\\n+/g,' | ').slice(0,900),[...(s?.querySelectorAll('button')||[])].map(b=>b.innerText.trim()||b.getAttribute('aria-label'))]`)
const wait = async (ok, ms) => { let h; for (const t = Date.now(); Date.now() - t < ms; await sleep(3000)) { h = await host(); if (ok(h)) break } return h }
const ready = (h) => h.states?.some((s) => s[1] === 'ready')
async function open(t, w) { await step(`start, ${t}`, () => q.startApp(tag, OFF)); await sleep(15000); log(`${t}, after the start: ${short(await host())} in the distro ${state()}`); const before = state(); log('open the workspace ' + short(await openIt(`/home/u/${w}/cw`).catch(String), 200)); const h = await wait(ready, 60000), s = { before, after: state(), host: h, said: await said() }; await q.shot(`${t}-opened`.replace(/\W+/g, '-')); log(`LOOK ${t}: ${short(s)}`); return s }
const quit = async () => { await step('quit', () => q.quitApp()); await q.killApp().catch(() => '') }
const refused = (t, s) => { verdict(`${t}: nothing installed and no server started`, !/\.orca/.test(s.after) && /server=0/.test(s.after), [s.before, s.after]); verdict(`${t}: the host says that the distro was replaced`, REPLACED.test(JSON.stringify([s.host, s.said])), [s.host, s.said]) }
async function go(full) {
  const w = `r${Date.now().toString(36).slice(-4)}`, clean = `${q.tmp}\\clean.tar`, same = `${q.tmp}\\same.tar`; q.hold('qarun')
  await hostProject(tag, w, { add: async () => { log('before the host: ' + state()); export_('image without Orca', clean); return q.addHost('qarun') } }); log('host ready ' + short(await host()) + ' in the distro ' + state())
  await quit(); const rec = q.stateFiles(tag).map((f) => [f, readFileSync(f, 'utf8')]).filter(([, t]) => /"linuxUser"/.test(t)).map(([f, t]) => [f.slice(-60), t.match(/"(linuxUser|distroId)":\s*"[^"]*"/g)]); log('saved record ' + short(rec)); if (!/linuxUser.*distroId|distroId.*linuxUser/.test(JSON.stringify(rec))) log('SETUP: the host was saved without its Linux user or id, the texts below may be the older ones')
  if (full) { export_('image of the original', same); replace(same, 'a copy of the same distro'); const s = await open('same distro', w); verdict('2, the same distro imported again: opening the workspace connects without a click in Settings', ready(s.host), [s.host, s.said]); await quit() }
  replace(clean, 'another distro'); const s = await open('another distro', w); refused('1, another distro', s); if (!full) return
  log('row ' + short(await row())); await q.shot('row-replaced'); log('Connect ' + await q.click(q.rect(`[...document.querySelectorAll('[data-settings-section="wsl-hosts"] button')].find(b=>/^Connect$/.test(b.innerText.trim())&&!b.disabled)`))); const h = await wait(ready, 240000); await q.shot('after-connect'); verdict('1, after Connect in Settings: the server is installed and the host is ready', ready(h) && /\.orca-remote/.test(state()), [h, state()]); await quit()
  replace(clean, 'another distro again'); const r = await open('another distro again', w); refused('Remove, before it', r); log('row ' + short(await row()))
  await js(`const b=[...document.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')||'').startsWith('More actions for qarun'));b?.dispatchEvent(new PointerEvent('pointerdown',e0));b?.dispatchEvent(new PointerEvent('pointerup',e0));await zz(1200);if(!document.querySelector('[role=menu]'))b?.click();await zz(1200);return !!b`).then((x) => log('menu ' + x)); log('Remove… ' + await q.click(q.rect(`[...document.querySelectorAll('[role=menuitem]')].find(e=>/^Remove/.test(e.innerText.trim()))`))); await sleep(2500); const d = await js(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | '))`); await q.shot('remove-dialog'); log('dialog ' + short(d)); log('Remove ' + await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].filter(b=>/^Remove/.test(b.innerText.trim())&&!b.disabled).at(-1)`)))
  const heard = new Set(); let e; for (let i = 0; i < 20; i++) { await sleep(2000); for (const m of await js(`return [...document.querySelectorAll('[data-sonner-toast],[role=dialog],[role=alertdialog]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,400))`)) heard.add(m); e = await host(); if (!e.listed && i > 4) break } await q.shot('removed'); verdict('Remove: the host is gone after one confirmed Remove', e.listed === false, [e, [...heard]]); verdict('Remove: nothing was installed in the distro', !/\.orca/.test(state()) && /server=0/.test(state()), state()); log('shown after Remove ' + short([...heard]))
}
export async function run(full = true) { app(); await cases([full ? 'replaced distro, all steps' : 'replaced distro, case 1', () => go(full)]) }
export { export_, replace, row, wait, ready, host }
