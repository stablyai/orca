// what starts a stopped distro behind a letter when Orca starts: a restored terminal, or something else?
import * as q from './lib.mjs'
import { app, content, map } from './repoint.mjs'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const { step, log, js } = q
const A = '\\\\wsl.localhost\\qarun', B = '\\\\wsl.localhost\\qastop', LOCAL = 'C:\\decoy', SHARE = '\\\\localhost\\qadecoy', trace = join(q.out, 'processes.txt'), sum = []
const now = () => new Date().toISOString().slice(11, 23)
const select = (re) => step('open ' + re, () => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>new RegExp(A.re).test(w.path));if(!w)return 'none';g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(8000);return w.path`, { re }))
const terms = () => js(`const id=g().activeWorktreeId;return {active:id?.replace(/^.*?::/,''),tabs:(g().tabsByWorktree[id]||[]).map(t=>[t.title,(g().ptyIdsByTabId[t.id]||[]).length]),notice:(document.body.innerText.match(/[^\\n]*(stopped|not running|held|Start |waiting)[^\\n]*/gi)||[]).slice(0,8),screen:[...document.querySelectorAll('.xterm')].filter(e=>e.offsetParent).map(e=>e.closest('[data-pane-id],[class*=pane]')?.innerText?.slice(0,300)),buttons:[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&/^(Start|Open|Wake|Resume|Restart)/.test(b.innerText.trim())).map(b=>b.innerText.trim())}`)
const watch = () => { let first = null, stop = false; const p = (async () => { while (!stop) { if (!first && q.running().includes('qastop')) first = now(); await q.sleep(150) } })(); return async () => { stop = true; await p; return first } }
const near = (at) => { if (!at || !existsSync(trace)) return 'no trace'; const s = (t) => t.split(':').reduce((a, x) => a * 60 + Number(x), 0); return readFileSync(trace, 'utf8').split('\n').filter((l) => { const d = s(l.slice(0, 12)) - s(at); return d > -4 && d < 1.5 && !/--list|wslhost|msrdc/.test(l) && !/wsl\.exe pid=\d+ parent=\d+ $/.test(l) }).map((l) => l.slice(0, 330)).join('\n') }
const ft = (d) => q.sh('pwsh', ['-NoProfile', '-File', join(q.here, 'filetrace.ps1'), d, q.tmp], 180000)
const savedAnswer = () => { const o = []; for (const f of q.stateFiles('launch')) { let t; try { t = readFileSync(f, 'latin1') } catch { continue } const c = t.split(/R:\\+home/).length - 1, n = f.split(/[\\/]/).pop(); if (c) o.push(`${n}: ${c} mentions of R:\\home`); if (/drive|letter|mapped/i.test(n)) o.push(`${n}: ${t.slice(0, 500)}`); for (const m of [...t.matchAll(/.{0,40}"letter":"R".{0,90}/g)].slice(0, 2)) o.push(`${n}: ${m[0]}`) } return o.join('\n  ') || 'nothing about R' }
async function one(name, { first, then, open = 'w4.frf$', held = false, keep = false }) {
  log(`\n===== ${name}`); q.hold('qarun'); q.hold('qastop'); await first(); log(`LETTERS saved run: ${q.letter('R')}`)
  await step('app start, first mapping', () => q.startApp('launch')); await select(open); log(JSON.stringify(await terms())); await step('quit', () => q.quitApp()); if (!keep) log('close the background terminals, as a reboot does: ' + q.cmd('taskkill /F /T /IM electron.exe & taskkill /F /IM OpenConsole.exe').replace(/\s+/g, ' ').slice(0, 160))
  await then(); log(`LETTERS now: ${q.letter('R')}`)
  if (!held) for (let i = 0; i < 4; i++) { await step('stop qastop, wait 20 s', () => q.stopDistro('qastop')); if (!q.running().includes('qastop')) break }
  if (!held && q.running().includes('qastop')) { sum.push(`${name}: INVALID, qastop did not stay stopped before Orca started`); log(sum.at(-1)); return }
  log('SAVED in profile: ' + savedAnswer()); if (!held) log('file trace: ' + ft('start')); const w = watch(), t0 = now(); await step('app start', () => q.startApp('launch')); if (!held) { await q.sleep(4000); const o = ft('stop'); writeFileSync(join(q.out, `files-${name.slice(0, 1)}.txt`), o); log('OPENED\n' + o.split('all processes started')[0].slice(0, 5000)) } await step('45 s idle', () => q.sleep(45000)); const at = await w()
  const t = await terms(); log(JSON.stringify(t)); await q.shot(name.replace(/\W+/g, '-').slice(0, 60))
  sum.push(`${name}: ${held ? '' : at ? `qastop STARTED at ${at} (app start ${t0})` : 'qastop stayed stopped'} | ${JSON.stringify(t)}`); log(sum.at(-1)); if (at && !held) log('processes from 4 s before it was seen running\n' + near(at))
  if (!held && !at && t?.buttons?.length) { await step(`click ${t.buttons[0]}`, async () => { const c = await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.offsetParent&&/^(Start|Open|Wake|Resume|Restart)/.test(b.innerText.trim()))`)); await q.sleep(12000); return [c, await terms()] }, 900); await q.shot(name.replace(/\W+/g, '-').slice(0, 50) + '-clicked') }
  await step('quit', () => q.quitApp())
}
export async function run() {
  app(); content('frf', 'fzf'); map.none('S'); map.net(A); spawn('pwsh', ['-NoProfile', '-File', join(q.here, 'proctrace.ps1'), trace], { stdio: 'ignore', windowsHide: true }).unref()
  await step('start app', () => q.startApp('launch')); await step('settings', q.basics); await step('add frf', () => q.addProject('R:\\home\\u\\w4\\frf', 'folder'), 400); await select('w4.frf$'); await step('quit', () => q.quitApp())
  const toA = () => map.net(A), toB = () => map.net(B)
  await one('1 restored terminal, R: was qarun, now stopped qastop, listed once', { first: toA, then: toB })
  await one('2 same, listed twice', { first: toA, then: () => map.twice(B) })
  await one('8 same as 1, background terminal still alive', { first: toA, then: toB, keep: true })
  await one('3 Home open instead of the terminal, listed once', { first: toA, then: toB, open: 'projects.Home' })
  await one('4 Home open, listed twice', { first: toA, then: () => map.twice(B), open: 'projects.Home' })
  await one('5 R: was a local folder, now stopped qastop', { first: map.local, then: toB })
  await one('6 R: was a Windows share, now stopped qastop', { first: () => map.net(SHARE), then: toB })
  await one('7 R: was qastop, now a Windows share: terminal must start', { first: toB, then: () => map.net(SHARE), held: true })
  log('\nSUMMARY\n' + sum.join('\n')); map.none('R'); process.exit(0)
}
