import * as q from '../../lib.mjs'
const { step, log, js, wsl, cmd } = q
async function pass(tag) {
  await step(`${tag}: stop qarun, wait 20 s without the app`, () => q.stopDistro('qarun'))
  await step(`${tag}: start app`, () => q.startApp())
  await step(`${tag}: 60 s idle`, async () => { await q.sleep(60000); return q.moved() }, 700); await q.shot(tag + '-idle')
  for (const n of ['gr', 'frf', 'sg']) {
    await step(`${tag}: open chat ${n}`, () => q.openMoved(n))
    await step(`${tag}: / and @ ${n}`, () => q.menus(), 900)
    await step(`${tag}: model picker ${n}`, async () => { const r = await q.picker(); await q.sleep(8000); return r }, 900)
    await step(`${tag}: model picker again ${n}`, async () => { const r = await q.picker(); await q.sleep(8000); return r }, 300)
  }
  await js("document.querySelector('.none')"); await step(`${tag}: picker screenshot`, async () => { await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>/, Claude$/.test(b.getAttribute('aria-label')||'')&&b.offsetParent)`)); await q.sleep(3000); const s = await q.shot(tag + '-picker'); await q.esc(); return s })
  await step(`${tag}: hosts`, () => js('return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.distro,x.state])'))
  await step(`${tag}: quit`, () => q.quitApp())
}
wsl('--terminate', 'qastop'); log('letters: ' + q.unmap('R') + q.unmap('S'))
await pass('no letters')
await step('map R: again, session only (this starts qarun)', () => cmd('net use R: \\\\wsl.localhost\\qarun /persistent:no'))
await pass('R mapped')
