import * as q from '../../lib.mjs'
const { step, log } = q
log('opencode stand-in ' + q.buildOpencode()); log('letters: ' + q.unmap('R') + q.unmap('S'))
await step('stop qarun, wait 20 s without the app', () => q.stopDistro('qarun'))
await step('start app (opencode stand-in on PATH)', () => q.startApp())
await step('30 s idle', () => q.sleep(30000)); log('opencode calls so far:\n' + q.opencodeLog())
for (const n of ['gr', 'frf', 'sg']) {
  await step(`open chat ${n}`, () => q.openMoved(n), 200)
  for (const k of [1, 2, 3]) await step(`model picker ${k} ${n}`, async () => { const r = await q.picker(); await q.sleep(10000); return [r[0], r[1]?.slice(1)] }, 400)
}
await step('picker screenshot', async () => { await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>/, Claude$/.test(b.getAttribute('aria-label')||'')&&b.offsetParent)`)); await q.sleep(3000); const s = await q.shot('picker-opencode'); await q.esc(); return s })
log('opencode calls:\n' + q.opencodeLog())
await step('quit', () => q.quitApp())
