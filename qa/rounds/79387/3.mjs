import * as q from '../../lib.mjs'
const { step, log, js } = q
await step('start app', () => { q.hold('qarun'); return q.startApp() })
await step('hosts', () => js("for(let i=0;i<60;i++){const s=await window.api.runtimeEnvironments.wslHosts.getStatuses();if(s.some(x=>x.state==='ready'))return s;await zz(2000)}return await window.api.runtimeEnvironments.wslHosts.getStatuses()"))
const N = ['sg', 'rg', 'zg', 'frf', 'fzf']
await step('move all projects', () => q.moveAll('qarun'), 4000)
await q.leaveSettings(); await q.sleep(5000)
await step('moved section', () => q.moved(), 3000); await q.shot('after-move')
for (const n of N) { await step(`open moved chat ${n}`, () => q.openMoved(n)); await q.shot('moved-' + n) }
for (const n of N) { await q.openMoved(n); await step(`say m1 ${n}`, () => q.say('turn-1 edit-m1', 12000)); await step(`say m2 ${n}`, () => q.say('turn-1 edit-m2', 7000)) }
log('files\n' + q.snap('qarun')); log('agent\n' + q.agentTail(40))
for (const n of N) { await q.openMoved(n); await step(`rewind files to before m2 ${n}`, () => q.rewind('edit-m2')) }
log('files after rewind\n' + q.snap('qarun'))
await step('moved section', () => q.moved(), 3000)
await step('quit', () => q.quitApp())
