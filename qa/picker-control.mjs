// one script for the fixed and the unfixed build: does the model picker touch the chat's distro?
import * as q from './lib.mjs'
const { step, log, guest, cmd, js } = q
export async function run(distro = 'qarun', tag = 'picker', n1 = 'pg', n2 = 'fpf') {
  log(`app sha ${q.sh('git', ['-C', q.root, 'rev-parse', 'HEAD'])}`); log('agent ' + q.buildAgent()); log('opencode ' + q.buildOpencode())
  guest(distro, 'guest-content.sh', distro, n1, n2); q.hold(distro)
  log('drop R ' + q.dropLetter('R')); log(cmd(`net use R: \\\\wsl.localhost\\${distro} /persistent:no`)); log(q.letter('R'))
  await step('start app', () => q.startApp(tag)); await step('settings', q.basics)
  await q.projects([[n1, `\\\\wsl.localhost\\${distro}\\home\\u\\w4\\${n1}`, 'git'], [n2, `R:\\home\\u\\w4\\${n2}`, 'folder']])
  const pick = (t) => step(t, async () => { const r = await q.picker(); await q.sleep(10000); return [r[0], r[1]?.slice(-1)] }, 400)
  await pick('running: picker 1'); await pick('running: picker 2'); log('opencode calls while running:\n' + q.opencodeLog())
  await step('add host', () => q.addHost(distro), 400); await step('move', () => q.moveAll(distro), 2500); await q.leaveSettings()
  await step('moved', () => q.moved(), 1500); await step('quit', () => q.quitApp())
  await step('stop distro, wait 20 s', () => q.stopDistro(distro)); await step('start app', () => q.startApp(tag)); await step('30 s idle', () => q.sleep(30000))
  for (const n of [n1, n2]) { await step(`open chat ${n}`, () => q.openMoved(n), 250); for (const k of [1, 2, 3]) await pick(`stopped: picker ${k} ${n}`) }
  await step('hosts', () => js('return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.distro,x.state])'))
  log('opencode calls at the end:\n' + q.opencodeLog()); await step('quit', () => q.quitApp())
}
