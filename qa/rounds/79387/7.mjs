import * as q from '../../lib.mjs'
const { step, log, cmd, wsl } = q
const map = (l, to) => step(`map ${l}: -> ${to}`, () => q.unmap(l) + ' / ' + cmd(`net use ${l}: ${to} /persistent:no`))
const sub = (l, to) => step(`subst ${l}: -> ${to}`, () => q.unmap(l) + ' / ' + cmd(`subst ${l}: ${to} & subst`))
const R = '\\\\wsl.localhost\\qarun', B = '\\\\wsl.localhost\\qastop'
async function say(n, ...ts) { await step(`open ${n}`, () => q.openMoved(n), 250); for (const t of ts) await step(`say ${t} in ${n}`, () => q.say('turn-1 edit-' + t, 13000), 420) }
const up = (t) => step(`${t}: start app`, () => q.startApp())
const down = () => step('quit', () => q.quitApp())
log(cmd('net share qadecoy=C:\\decoy /grant:everyone,full'))
for (const n of ['frf', 'fzf']) q.ps(`Set-Content C:\\decoy\\home\\u\\w4\\${n}\\a.txt 'win base'`)
q.hold('qarun'); q.hold('qastop'); log(q.allSnap())

await map('R', R); await sub('S', R); await up('A letter re-pointed while Orca runs')
await say('gr', 'l1', 'l2'); await map('R', B)
await step('rewind files before l2 in gr', () => q.rewind('edit-l2'), 500); log(q.allSnap()); log(q.agentTail(8)); await down()

await sub('S', 'C:\\decoy'); await up('B R: leads to qastop (running), S: to C:\\decoy, before start')
await say('gr', 'p1', 'p2'); await step('rewind files before p2 in gr', () => q.rewind('edit-p2'), 500)
await say('frf', 'p1'); await say('fzf', 'p1'); log(q.allSnap()); log(q.agentTail(16)); await down()

wsl('--terminate', 'qastop'); await up('C R: leads to qastop, now stopped'); await say('gr', 's1', 's2')
await step('rewind files before s2 in gr', () => q.rewind('edit-s2'), 500); log(q.agentTail(8)); await down()

await step('remove both letters', () => q.unmap('R') + q.unmap('S')); await up('D letters gone'); await say('gr', 'g1'); await say('fzf', 'g1'); log(q.agentTail(8)); await down()

await map('R', '\\\\localhost\\qadecoy'); await up('E R: leads to an ordinary Windows share'); await say('gr', 'w1', 'w2')
await step('rewind files before w2 in gr', () => q.rewind('edit-w2'), 500); log(q.agentTail(8)); await down()

await map('R', R); await up('F letter right again'); await say('gr', 'z1'); log(q.agentTail(4)); await down()
q.hold('qastop'); log(q.allSnap())
