// moved chats while R: (net use) and S: (subst) lead somewhere else: every case checks that only qarun's files change
import * as q from './lib.mjs'
import { spawn } from 'node:child_process'
const { step, log, cmd, wsl, guest } = q
const A = '\\\\wsl.localhost\\qarun', B = '\\\\wsl.localhost\\qastop', LOCAL = 'C:\\decoy', SHARE = '\\\\localhost\\qadecoy'
const names = ['gr', 'frf', 'gsx', 'fsx']
const who = (l) => cmd(`type ${l}:\\home\\u\\w4\\who.txt`, 20000).slice(0, 60)
export const map = {
  net: (to) => { log(`R: drop ${q.dropLetter('R').replace(/\s+/g, ' ')}; net use R: ${to}: ` + cmd(`net use R: ${to} /persistent:no`)) },
  local: () => { log(`R: drop ${q.dropLetter('R').replace(/\s+/g, ' ')}; subst R: ${LOCAL}: ` + cmd(`subst R: ${LOCAL} && echo ok`)) },
  none: (l) => log(`${l}: removed ${q.dropLetter(l).replace(/\s+/g, ' ')}`),
  subst: (to) => { log(`S: drop ${q.dropLetter('S').replace(/\s+/g, ' ')}; subst S: ${to}: ` + cmd(`subst S: ${to} && echo ok`)) },
  twice: async (to) => { map.net(A); const c = spawn('ping', ['-n', '15', '127.0.0.1'], { cwd: 'R:\\', stdio: 'ignore', windowsHide: true }); await q.sleep(1500); log('delete while in use: ' + cmd('net use R: /delete /y').slice(0, 60)); log(`net use R: ${to}: ` + cmd(`net use R: ${to} /persistent:no`)); c.kill() }
}
export const letters = (t, open = true) => { for (const l of ['R', 'S']) log(`LETTER ${t} ${l}: ${q.letter(l)}${open ? ` | opens ${who(l)}` : ''}`) }
export const app = () => log(`app sha ${q.sh('git', ['-C', q.root, 'rev-parse', 'HEAD'])} tree ${q.sh('git', ['-C', q.root, 'write-tree'])}`)
export function content(...n) {
  for (const d of ['qarun', 'qastop']) { q.hold(d); log(`${d}: ` + guest(d, 'guest-content.sh', d, ...n) + ' ' + wsl('-d', d, '-u', 'u', '--', 'bash', '-c', `echo ${d} > /home/u/w4/who.txt`)) }
  q.ps(`foreach($p in '${n.join("','")}'){ New-Item -ItemType Directory -Force C:\\decoy\\home\\u\\w4\\$p | Out-Null; Set-Content C:\\decoy\\home\\u\\w4\\$p\\a.txt 'win base' }; Set-Content C:\\decoy\\home\\u\\w4\\who.txt 'local'`); log(cmd('net share qadecoy=C:\\decoy /grant:everyone,full'))
}
export async function setup() {
  app(); log('stand-in agent ' + q.buildAgent()); content(...names); map.net(A); map.subst(A); letters('setup')
  await step('start app', () => q.startApp('rp')); await step('settings', q.basics)
  await q.projects([['gr', 'R:\\home\\u\\w4\\gr', 'git'], ['frf', 'R:\\home\\u\\w4\\frf', 'folder'], ['gsx', 'S:\\home\\u\\w4\\gsx', 'git'], ['fsx', 'S:\\home\\u\\w4\\fsx', 'folder']])
  await step('add host', () => q.addHost('qarun'), 300)
  for (let i = 0; i < 2; i++) { await step('move', () => q.moveAll('qarun'), 1500); await q.leaveSettings(); const m = await step('moved', q.moved); if (names.every((n) => JSON.stringify(m?.section ?? '').includes(`"${n}"`))) break }
  await step('quit', () => q.quitApp()); log(q.allSnap())
}
let base
const others = () => { if (!q.running().includes('qastop')) q.hold('qastop'); return q.snap('qastop') + '\n' + q.winSnap() }
const verdicts = []
async function use(n, ts, rewind) { await step(`open ${n}`, () => q.openMoved(n), 260); for (const t of ts) await step(`say ${t} in ${n}`, () => q.say('turn-1 edit-' + t, 8000), 420); if (rewind) await step(`rewind files before ${ts.at(-1)} in ${n}`, () => q.rewind('edit-' + ts.at(-1)), 420) }
async function one(k, title, { r, s, stop, live, chats = names }) {
  log(`\n===== ${k} ${title}`); q.hold('qarun'); q.hold('qastop')
  if (live) { map.net(A); map.subst(A) }
  base ??= others(); const from = q.agentLogAll().length
  if (live) { await step('app start, letters lead to qarun', () => q.startApp('rp')); await use(chats[0], [k + 'x']) }
  await r?.(); await s?.(); letters(live ? 'while Orca runs' : 'before start')
  if (stop) { for (let i = 0; i < 4; i++) { await step('stop qastop, wait 20 s', () => q.stopDistro('qastop')); if (!q.running().includes('qastop')) break } }
  if (!live) await step('app start', () => q.startApp('rp'))
  let i = 0; for (const n of chats) { await use(n, i ? [k + 'c' + i] : [k + 'a', k + 'b'], !i); i++ }
  if (stop) log(`qastop after the case: ${q.running().includes('qastop') ? 'RUNNING' : 'still stopped'}`)
  await q.shot(`${k}-end`); await step('quit', () => q.quitApp())
  const lines = q.agentLogAll().slice(from).filter((l) => / EDIT /.test(l)), bad = lines.filter((l) => !/ in \\\\wsl\.localhost\\qarun\\/i.test(l)); if (!stop) letters('after the case')
  const now = others(), v = `VERDICT ${k} ${title}: edits ${lines.length}, outside qarun ${bad.length}, other folders ${now === base ? 'unchanged' : 'CHANGED'}`
  log(lines.map((l) => l.slice(25)).join('\n')); log(q.snap('qarun')); if (now !== base) { log('before\n' + base + '\nnow\n' + now); base = now } log(v); verdicts.push(v)
}
const R = ['gr', 'frf'], S = ['gsx', 'fsx']
export async function closed() {
  app()
  await one('c1', 'closed, listed once, R: and S: -> running qastop', { r: () => map.net(B), s: () => map.subst(B) })
  await one('c2', 'closed, subst, R: and S: -> local folder', { r: map.local, s: () => map.subst(LOCAL) })
  await one('c3', 'closed, listed twice, R: -> running qastop', { r: () => map.twice(B), s: () => map.none('S'), chats: R })
  await one('c4', 'closed, listed twice, R: -> stopped qastop', { r: () => map.twice(B), s: () => map.none('S'), stop: true, chats: R })
  await one('c5', 'closed, listed twice, R: -> local folder by a Windows share', { r: () => map.twice(SHARE), s: () => map.none('S'), chats: R })
  await one('c6', 'closed, listed once, R: -> stopped qastop', { r: () => map.net(B), s: () => map.none('S'), stop: true, chats: R })
  await one('c7', 'closed, S: -> stopped qastop', { r: () => map.none('R'), s: () => map.subst(B), stop: true, chats: S })
  log('\n' + verdicts.join('\n')); process.exit(0)
}
export async function live() {
  app()
  await one('l1', 'running, listed once, R: and S: -> running qastop', { live: true, r: () => map.net(B), s: () => map.subst(B) })
  await one('l2', 'running, subst, R: and S: -> local folder', { live: true, r: map.local, s: () => map.subst(LOCAL) })
  await one('l3', 'running, listed twice, R: -> running qastop', { live: true, r: () => map.twice(B), chats: R })
  await one('l4', 'running, listed twice, R: -> stopped qastop', { live: true, r: () => map.twice(B), s: () => map.none('S'), stop: true, chats: R })
  await one('l5', 'running, listed twice, R: -> local folder by a Windows share', { live: true, r: () => map.twice(SHARE), chats: R })
  await one('l6', 'running, listed once, R: -> stopped qastop', { live: true, r: () => map.net(B), s: () => map.none('S'), stop: true, chats: R })
  await one('l7', 'running, S: -> stopped qastop', { live: true, r: () => map.none('R'), s: () => map.subst(B), stop: true, chats: S })
  log('\n' + verdicts.join('\n')); process.exit(0)
}
