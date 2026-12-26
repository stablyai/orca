// #83449: after Start on a stopped distro the pane keeps a card until its terminal takes keys. Real clicks and real keys only. No agent involved
import { existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { hostProject, answers, onlyRealKeys, ready, keys, terminal } from './bridge-drop.mjs'
const { step, log, js, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 3000) => JSON.stringify(x)?.slice(0, n), up = () => q.running().split(',').includes('qarun'), all = []
const VISIBLE = `(e=>e.getClientRects().length>0)`, SCREEN = `[...document.querySelectorAll('.xterm')].filter(${VISIBLE}).map(e=>e.innerText).join('').replace(/\\s+/g,'')`
/** in the window, every 100 ms: cards (seen/all), host state, each pane's state, focus; kept only when something changes. Time is Date.now() */
const record = () => js(`clearInterval(window.__sc?.iv);const R=window.__sc={rows:[],host:null,click:null,ticks:0,maxGap:0,last:Date.now()};if(!window.__scOn){window.__scOn=1;window.addEventListener('click',e=>{const b=e.target.closest?.('button');if(b&&/^(Start|Connect)$/.test(b.innerText.trim())&&window.__sc.click===null)window.__sc.click=Date.now()},true)}
  const see=${VISIBLE},n=s=>{const l=[...document.querySelectorAll(s)];return [l.filter(see).length,l.length]};let busy=false;const tick=()=>{const t=Date.now();R.maxGap=Math.max(R.maxGap,t-R.last);R.last=t;R.ticks++;if(!busy){busy=true;window.api.runtimeEnvironments.wslHosts.getStatuses().then(l=>{R.host=l.map(x=>x.state+(x.startingForUser?'+user':'')).join()},e=>{R.host='ERR '+e.message}).finally(()=>{busy=false})}
  const f=document.activeElement,row={stopped:n('[data-terminal-wsl-host-stopped]'),starting:n('[data-terminal-wsl-host-starting]'),buttonsInStarting:document.querySelectorAll('[data-terminal-wsl-host-starting] button').length,host:R.host,panes:[...document.querySelectorAll('.pane[data-pane-id]')].map(p=>[p.dataset.paneId,p.dataset.ptyRecoveryState??null,!!p.querySelector('[data-terminal-wsl-host-stopped]'),!!p.querySelector('[data-terminal-wsl-host-starting]')]),focus:f===document.body?'body':(f?.className||f?.tagName||'').toString().slice(0,40)},s=JSON.stringify(row);if(s!==R.was){R.was=s;R.rows.push([t,row])}};tick();R.iv=setInterval(tick,100);return 1`)
const rows = () => js(`return {rows:window.__sc.rows,click:window.__sc.click,ticks:window.__sc.ticks,maxGap:window.__sc.maxGap}`), cards = () => js(`const n=s=>document.querySelectorAll(s).length;return [n('[data-terminal-wsl-host-stopped]'),n('[data-terminal-wsl-host-starting]')]`)
const enter = async () => { const W = await q.win(), e = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }; await W.send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', unmodifiedText: '\r', ...e }); await W.send('Input.dispatchKeyEvent', { type: 'keyUp', ...e }); W.close() }
let next = 2000 + Math.floor(Math.random() * 3000)
/** one line, real keys and Enter; shown = the typed text, answered = the shell's result */
async function line(wait = 15000) { const k = String(next += 7), at = Date.now(); await keys(`factor ${k}`); await enter(); const typed = Date.now(); let r; for (;;) { r = await js(`const s=${SCREEN};return {shown:s.includes('factor'+A.k),answered:s.includes(A.k+':')}`, { k }); if (r.answered || Date.now() - typed > wait) return { k, at, typed, ...r, ms: Date.now() - typed }; await sleep(150) } }
const START = `[...document.querySelectorAll('[data-terminal-wsl-host-stopped] button')].find(b=>${VISIBLE}(b)&&/^Start$/.test(b.innerText.trim()))`
const close = async () => { await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await sleep(4000) }
/** Orca opened with the distro stopped and the stopped card on screen */
async function stoppedStart(tag, name) {
  await close(); for (let k = 0; k < 4; k++) { await step('stop the distro, 20 s', () => q.stopDistro('qarun')); if (!up()) break } if (up()) throw new Error('SETUP: the distro does not stay stopped')
  const r = await step('start app again', () => q.startApp(tag, OFF)); if (!/page up/.test(String(r))) throw new Error('SETUP: Orca did not start'); for (let i = 0; i < 40 && !(await cards())[0]; i++) await sleep(500); await sleep(3000)
  const c = await cards(); await q.shot(`${name}-stopped`); log(`${name}: cards before Start [stopped, starting] ${short(c)}, distro running ${up()}`); if (!c[0]) { log(`RESULT ${name}: SETUP, no stopped card`); return false } return true
}
/** times after the click, from the window's own readings */
function times({ rows, click, ticks, maxGap }) {
  if (!click) return { problem: 'the click was not seen by the window' }; const t0 = click, at = (f) => { const r = rows.find(([t, x]) => t >= t0 && f(x)); return r ? r[0] - t0 : null }, none = (x) => !x.stopped[1] && !x.starting[1]
  let gap = 0; const first = rows.findIndex(([t, x]) => t >= t0 && x.starting[1] > 0); if (first > 0) for (let i = first - 1; i >= 0 && none(rows[i][1]); i--) gap = rows[first][0] - rows[i][0]
  const ready = at((x) => /ready/.test(x.host ?? '')), lastCard = rows.findLastIndex(([, x]) => !none(x)), gone = lastCard >= 0 && rows[lastCard + 1] ? rows[lastCard + 1][0] - t0 : null
  return { startingShown: at((x) => x.starting[1] > 0), gapBetweenCards: gap, buttonsInStarting: Math.max(0, ...rows.map(([, x]) => x.buttonsInStarting)), ready, connected: at((x) => x.panes.length && x.panes.every((p) => p[1] === 'connected')), cardGone: gone, readyToGone: ready !== null && gone !== null ? gone - ready : null, focusAfter: rows.at(-1)[1].focus, ticks, maxGap }
}
const report = async (name, extra) => { const r = await rows(), t0 = r.click ?? r.rows[0]?.[0]; log(`RESULT ${name}: ${short({ ...times(r), ...extra })}`); log(`${name}, every change [ms after Start, reading] ${short(r.rows.filter(([t]) => t >= t0 - 1000).map(([t, x]) => [t - t0, x]), 9000)}`); all.push([name, times(r), extra]) }
const untilGone = async (ms = 120000) => { const t = Date.now(); while (Date.now() - t < 5000 && !(await js(`return window.__sc.rows.some(([,x])=>x.starting[1]>0)`))) await sleep(30); while (Date.now() - t < ms) { const c = await cards(); if (!c[0] && !c[1]) return true; await sleep(40) } return false }
const cases = {
  async pane(tag, n, mark) {
    for (let i = 1; i <= n; i++) {
      const name = `try ${i}`; if (!await stoppedStart(tag, name)) continue; const old = () => js(`return ${SCREEN}.includes(A.m)`, { m: mark.m }), before = await old(); await record(); const c = await q.click(q.rect(START)); let mid = null; const pic = sleep(1500).then(() => q.shot(`${name}-starting`)).catch(() => '')
      const gone = await untilGone(), focus = await js(`return document.activeElement?.className||document.activeElement?.tagName`), l = await line(); await pic; const r = await rows(); let second = null; if (!l.answered) { log(`first line not answered, focus ${focus}, click into the terminal ${short(await terminal())}`); second = await line() } await q.shot(`${name}-after`)
      await report(name, { click: c, cardsGone: gone, focusWhenTyping: focus, line: { shown: l.shown, answered: l.answered, typingBegan: l.at - (r.click ?? 0), ms: l.ms }, secondLineAfterAClick: second && { shown: second.shown, answered: second.answered }, oldTextOnScreen: { withStoppedCard: before, after: await old() } }); mark.m = `${(second ?? l).k}:`
    }
  },
  async outside(tag) {
    const name = 'c, distro started from outside'; if (!await stoppedStart(tag, 'c')) return; await record(); const t = Date.now(); q.hold('qarun'); await sleep(75000); const r = await rows(); log(`RESULT ${name}: the Starting card ${r.rows.some(([, x]) => x.starting[1]) ? 'APPEARED' : 'never appeared'} in 75 s, distro running ${up()}, now ${short(r.rows.at(-1)[1])}`); log(`${name}, every change ${short(r.rows.map(([a, x]) => [a - t, x]), 8000)}`); await q.shot('c-after')
  },
  async settings(tag) {
    const name = 'b, Start in Settings'; if (!await stoppedStart(tag, 'b')) return; await js(`g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(4000);return 1`); log('row ' + short(await js(`return document.querySelector('[data-settings-section="wsl-hosts"]')?.innerText.replace(/\\n+/g,' | ')`))); await record()
    const c = await q.click(q.rect(`[...document.querySelectorAll('[data-settings-section="wsl-hosts"] button')].find(b=>/^(Start|Connect)$/.test(b.innerText.trim())&&!b.disabled)`)); await js(`g().setActiveView('terminal');return 1`); await sleep(300); const seen = await cards(); await q.shot('b-starting'); const gone = await untilGone(); await terminal(); const l = await line(); await q.shot('b-after'); await report(name, { click: c, cardsBackInThePane: seen, cardsGone: gone, lineAfterAClick: { shown: l.shown, answered: l.answered } })
  },
  async split(tag) {
    if (!(await ready(60))) throw new Error('SETUP: host not connected'); await terminal(); const W = await q.win(); await W.press('d', 68, 10); W.close(); await sleep(8000); const n = await js(`return [...document.querySelectorAll('.pane[data-pane-id]')].filter(${VISIBLE}).length`); log('panes on screen ' + n); await q.shot('a-split'); if (n < 2) { log('RESULT a, split: SETUP, no second pane'); return }
    if (!await stoppedStart(tag, 'a')) return; await record(); const c = await q.click(q.rect(START)); await sleep(700); const each = await js(`return [...document.querySelectorAll('.pane[data-pane-id]')].map(p=>[p.dataset.paneId,!!p.querySelector('[data-terminal-wsl-host-starting]'),!!p.querySelector('[data-terminal-wsl-host-stopped]')])`); await q.shot('a-starting'); const out = []; const done = new Set(), t = Date.now()
    while (Date.now() - t < 120000 && done.size < n) { const free = await js(`return [...document.querySelectorAll('.pane[data-pane-id]')].filter(p=>!p.querySelector('[data-terminal-wsl-host-starting],[data-terminal-wsl-host-stopped]')).map(p=>p.dataset.paneId)`); for (const id of free.filter((x) => !done.has(x))) { done.add(id); const k = await q.click(q.rect(`document.querySelector('.pane[data-pane-id="${id}"] .xterm')`)), l = await line(); out.push([id, k, l.shown, l.answered, Date.now() - t]) } await sleep(40) }
    await q.shot('a-after'); await report('a, split', { click: c, 'cards 0.7 s later [pane, starting, stopped]': each, 'lines [pane, click, shown, answered, ms]': out })
  },
  /** the distro's disk is moved aside while it is stopped, so that the start really fails; put back afterwards */
  async fails(tag) {
    if (!process.env.GITHUB_ACTIONS) throw new Error('only on a runner'); if (!await stoppedStart(tag, 'd')) return; const base = q.ps("Get-ChildItem HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss | Get-ItemProperty | ? DistributionName -eq 'qarun' | % { $_.BasePath }").trim().replace(/^\\\\\?\\/, ''), disk = join(base, 'ext4.vhdx'), aside = disk + '.aside'; log('disk ' + disk); if (!base.toLowerCase().startsWith(q.tmp.toLowerCase()) || !existsSync(disk)) throw new Error('SETUP: unexpected disk')
    let moved = false; for (let i = 0; i < 30 && !moved; i++) { try { renameSync(disk, aside); moved = true } catch (e) { log('disk busy ' + e.code); await sleep(2000) } } if (!moved) { log('RESULT d, failing start: SETUP, the disk stays in use'); return }
    try { await record(); const c = await q.click(q.rect(START)); await sleep(1000); await q.shot('d-starting'); await sleep(8000); const mid = await js(`return {panes:[...document.querySelectorAll('.pane[data-pane-id]')].map(p=>p.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(-300)),text:document.body.innerText.replace(/\\n+/g,' | ').slice(0,1500)}`); await q.shot('d-10s'); log('d, 10 s after Start: ' + short(mid)); await sleep(50000); await q.shot('d-after'); const says = await js(`return {panes:[...document.querySelectorAll('.pane[data-pane-id]')].map(p=>p.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(-500)),notices:[...document.querySelectorAll('[data-sonner-toast],[role=dialog],[role=alertdialog]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,400))}`); await report('d, failing start', { click: c, 'shown after a minute': says }) } finally { renameSync(aside, disk); log('disk put back') }
  }
}
export async function run(tries, ...extra) {
  app(); onlyRealKeys(); const id = Date.now().toString(36).slice(-4), tag = 'sc' + id, w = 's' + id
  try { await hostProject(tag, w); if (!await answers()) throw new Error('SETUP: the first terminal does not answer'); await terminal(); const l = await line(); log('line before ' + short(l)); if (!l.answered) throw new Error('SETUP: the plain line is not answered'); await cases.pane(tag, tries, { m: `${l.k}:` }); for (const x of extra) try { await cases[x](tag) } catch (e) { log(`CASE ${x} THREW ` + e.stack); await q.shot('threw-' + x).catch(() => '') } } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') }
  try { await q.killApp() } catch {} log('RESULT all ' + short(all.map(([n, t, x]) => [n, t.startingShown, t.ready, t.cardGone, t.readyToGone, x?.line?.answered ?? null]), 4000)); process.exit(0)
}
