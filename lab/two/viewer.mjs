/* oxlint-disable -- throwaway lab driver: one desktop app, told what to do by two.mjs */
import fs from 'node:fs'
import { app, api, start, quit, policy, until, must, sleep, shot, log, UD, HOME } from '../ui/lib.mjs'
import * as ui from '../ui/ui.mjs'
import { meter } from '../ui/inside.mjs'
const G = 'main', p = () => app.page
const at0 = {}
const ops = {
  async launch(bun) {
    const ON = { killSwitch: false, rolloutPercent: 0 }
    policy(bun ? { 'linux-server': ON, 'linux-server-v2': ON, ...(bun === 'daemon' ? { 'linux-server-daemon': ON } : {}) } : {})
    fs.writeFileSync(`${UD}/orca-data.json`, JSON.stringify({
      settings: { uiLanguage: 'en', defaultTuiAgent: 'blank', terminalGpuAcceleration: 'off', sidebarSectionsIntro: 'dismissed', experimentalBunAotRuntime: Boolean(bun), telemetry: { optedIn: false, installId: '00000000-0000-4000-8000-000000000000', existedBeforeTelemetryRelease: false } },
      onboarding: { flowVersion: 4, closedAt: 1, outcome: 'completed', lastCompletedStep: 5 },
      ui: { contextualToursAutoEligible: false, contextualToursSeenIds: ['workspace-board', 'browser', 'browser-extensions', 'tasks', 'automations', 'workspace-creation'], browserImportHintHidden: true, worktreeCardsIntroNoticeSeen: true },
      repos: []
    }))
    await start()
    await sleep(4000)
    const b = p().getByRole('button', { name: 'Use Chat UI' })
    if (await b.isVisible().catch(() => false)) await b.click()
    must((await api('window.api.settings.get()')).experimentalBunAotRuntime === Boolean(bun), 'the Bun switch is not as asked')
    return api('window.api.updater.getVersion()')
  },
  addHost: () => ui.addHost('h1'),
  async connect() { const ms = await ui.connect('h1'); return { ms, env: ui.id('h1') } },
  disconnect: () => ui.disconnect('h1'),
  async open() {
    if (!(await until('the project', () => ui.row(G).isVisible(), 15000).catch(() => false))) await ui.addProject('h1', '/home/tester/demo', 'git')
    await ui.openWorkspace(G)
    await ui.term().waitFor({ timeout: 60000 })
    await sleep(3000)
    return { tabs: await ui.tabs().allInnerTexts() }
  },
  meter: () => meter(p()),
  start: () => p().evaluate(() => { __meter.start(); const { log, ...now } = __meter.at; globalThis.__at0 = now; log.length = 0 }),
  read: (id) => p().evaluate((id) => {
    const m = __meter.stop(), a = globalThis.__at0, d = {}
    for (const k of ['pictures', 'gaps', 'across', 'blocks', 'near', 'nearRepeats', 'nearMissing', 'nearEvicted', 'nearBehind', 'evictions']) d[k] = __meter.at[k] - (a?.[k] ?? 0)
    return { lines: __meter.lines(id), ...d, losses: m.losses, asked: m.asked, pushed: m.pushed, pause: m.seenGap }
  }, id),
  log: () => p().evaluate(() => __meter.at.log),
  see: (t, ms) => ui.see(new RegExp(t), ms).then(() => true),
  async type(t) {
    // While a phone has the terminal the app pauses the keyboard; a person takes it back first.
    const b = p().getByRole('button', { name: 'Take back', exact: true }).first()
    if (await b.isVisible().catch(() => false)) { await b.click(); await b.waitFor({ state: 'hidden' }); await sleep(1000) }
    return ui.type(t)
  },
  // The page's own thread stands still, as when the app is busy.
  stand(ms) { void p().evaluate((ms) => { const e = performance.now() + ms; while (performance.now() < e); }, ms).catch((e) => log('stand', e.message)) },
  // What the person's window really is, since the app picks the terminal's size from it.
  size: (w, h) => p().setViewportSize({ width: w, height: h }),
  offer: () => p().evaluate(() => window.api.mobile.getPairingQR({ address: '127.0.0.1', connectionMode: 'local-only' })),
  screen: () => ui.screen(),
  shot: (n) => shot(n),
  quit: () => quit()
}
process.on('message', async (m) => {
  try { process.send({ id: m.id, result: (await ops[m.op](...m.args)) ?? null }) } catch (e) { process.send({ id: m.id, error: String(e?.message ?? e).slice(0, 900) }) }
})
process.on('disconnect', () => { try { process.kill(-app.child.pid, 'SIGKILL') } catch {} process.exit(1) })
process.send({ ready: true })
