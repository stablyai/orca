import * as q from '../../lib.mjs'
const { step, log, cmd } = q
const R = '\\\\wsl.localhost\\qarun', B = '\\\\wsl.localhost\\qastop'
const see = (t) => log(`LETTERS ${t}: ${q.letter('R')}`)
const map = async (to) => { log(`map R: ${to}: ` + cmd(`net use R: ${to} /persistent:no`)); see('after mapping') }
q.hold('qarun'); q.hold('qastop')
see('at start'); log('clear R: ' + JSON.stringify(await q.clear('R'))); see('cleared'); log('clear S: ' + JSON.stringify(await q.clear('S')))
await map(R); log('delete at once: ' + cmd('net use R: /delete /y')); see('after delete')
await map(R); await step('app start', () => q.startApp()); await step('open gr', () => q.openMoved('gr'), 250); see('app running'); await step('quit', () => q.quitApp()); see('after quit')
log('clear R: ' + JSON.stringify(await q.clear('R'))); see('cleared'); await map(B)
log('what R: shows: ' + cmd('type R:\\home\\u\\w4\\gr\\a.txt')); log(q.allSnap())
await step('app start, R: leads to qastop', () => q.startApp()); await step('open gr', () => q.openMoved('gr'), 250)
await step('say c1 in gr', () => q.say('turn-1 edit-c1', 13000), 420); log(q.agentTail(5)); log(q.allSnap()); see('after say'); await step('quit', () => q.quitApp())
await step('stop qastop, wait 20 s', () => q.stopDistro('qastop'))
await step('app start, R: leads to stopped qastop', () => q.startApp()); await step('idle 30 s', () => q.sleep(30000))
await step('open gr', () => q.openMoved('gr'), 250); await step('say d1 in gr', () => q.say('turn-1 edit-d1', 13000), 420); log(q.agentTail(5)); see('end')
await step('quit', () => q.quitApp().catch(() => q.killApp()))
