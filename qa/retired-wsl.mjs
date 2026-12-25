// #82770 on a WSL host
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { texts } from './retired-texts.mjs'
const { step, log, js, guest, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x) => JSON.stringify(x)?.slice(0, 700)
export async function run(...names) {
  app(); const w = 'r' + Date.now().toString(36).slice(-4), tag = 'rw' + w, P = `/home/u/${w}/cw`; try {
    q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); log(q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `echo base b > ${P}/b.txt`)); await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics)
    await step('project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(3000);return r.path`, { p: `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw` })); await step('add host', () => q.addHost('qarun'), 300); await step('move', () => q.moveAll('qarun'), 600); await q.leaveSettings(); await sleep(5000)
    const hosts = async () => { let s; for (let i = 0; i < 40; i++) { s = await js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.distro,x.state])`).catch(String); if (/ready/.test(short(s))) break; await sleep(2000) } return s }
    const t = texts({ X: q, tag, row: 'qarun', w, open: () => openIt(P), connect: hosts }); if (!(await openIt(P))?.id) { log('SETUP: the project is not on the host, no case run'); return }
    for (const n of names) { log(`##### ${n}`); try { await openIt(P); if (n !== 'six') { await t[n](); continue }
      await t.six(); for (let i = 0; i < 4 && q.running().includes('qarun'); i++) await step('stop the distro', () => q.stopDistro('qarun')); log('distros running ' + (q.running() || 'none')); if (q.running().includes('qarun')) { log('SETUP: the distro does not stop, case not run'); continue }
      await step('start, host unreachable', () => q.startApp(tag, OFF)); await sleep(20000); log('row ' + short(await t.page())); await t.remove('6 host unreachable'); log('distros running ' + (q.running() || 'none')) } catch (e) { log(`CASE ${n} THREW ${e.stack}`); await q.shot('threw-' + n).catch(() => '') } }
  } catch (e) { log('CASE THREW ' + e.stack) } finally { try { await q.killApp() } catch {} process.exit(0) }
}
