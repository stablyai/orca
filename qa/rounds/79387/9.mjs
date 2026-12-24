import * as q from '../../lib.mjs'
const { step, log, cmd, wsl } = q
const R = '\\\\wsl.localhost\\qarun', B = '\\\\wsl.localhost\\qastop'
const lead = (to) => { log('drop R: ' + q.dropLetter('R')); log('  -> ' + q.letter('R')); if (to) { log(`map R: ${to}: ` + cmd(`net use R: ${to} /persistent:no`)); log('  -> ' + q.letter('R')) } }
const file = (d) => q.running().split(',').includes(d) ? wsl('-d', d, '--', 'sh', '-c', 'cd ~/w4; for p in gr frf; do echo $p: $(tr "\\n" "," < $p/a.txt); done') : d + ' stopped'
const files = () => log('qarun ' + file('qarun') + '\nqastop ' + file('qastop'))
async function use(tag, ...ts) { await step(`${tag}: app start`, () => q.startApp()); await step(`${tag}: 20 s idle`, () => q.sleep(20000)); await step(`${tag}: open gr`, () => q.openMoved('gr'), 300); for (const t of ts) await step(`${tag}: say ${t}`, () => q.say('turn-1 edit-' + t, 13000), 420); log(q.agentTail(3)) }
const down = () => step('quit', () => q.quitApp())
q.hold('qarun'); q.hold('qastop')
lead(B); files(); await use('one entry, R: -> qastop running', 'e1', 'e2'); files()
await step('rewind files before e2', () => q.rewind('edit-e2'), 500); files(); await q.shot('repointed'); await down()
await step('stop qastop, wait 20 s', () => q.stopDistro('qastop')); log('  -> ' + q.letter('R'))
await use('one entry, R: -> qastop stopped', 'f1'); files(); await down()
wsl('--terminate', 'qastop'); lead(null); await use('letter gone', 'g2'); files(); await down()
lead('\\\\localhost\\qadecoy'); await use('R: -> Windows share', 'h1', 'h2'); await step('rewind files before h2', () => q.rewind('edit-h2'), 500); files(); log(q.winSnap()); await down()
