import { describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'

const DESKTOP = { cols: 120, rows: 40 }
const PHONE = { cols: 48, rows: 24 }
function mk(ptyId: string, ms?: number | null) {
  const cfg = { getSettings: () => ({ mobileAutoRestoreFitMs: ms ?? null }) }
  const rt = new OrcaRuntimeService(ms === undefined ? undefined : partialRuntimeStore(cfg))
  let resizes = 0
  const sizes = new Map([[ptyId, DESKTOP]])
  rt.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => 'bash',
    resize: (id, cols, rows) => ((resizes += 1), sizes.set(id, { cols, rows }), true),
    getSize: (id) => sizes.get(id) ?? DESKTOP
  })
  rt.registerPty(ptyId, 'wt-1')
  rt.recordRendererGeometry(ptyId, DESKTOP.cols, DESKTOP.rows)
  const sub = (vp?: typeof PHONE, intent?: 'user') =>
    rt.handleMobileSubscribe(ptyId, 'phone-1', vp, intent ? { intent } : undefined)
  const unsub = () => rt.handleMobileUnsubscribe(ptyId, 'phone-1')
  const claim = () => rt.updateMobileViewport(ptyId, 'phone-1', PHONE, true)
  const reopen = (vp?: typeof PHONE, intent?: 'user') => (unsub(), sub(vp, intent))
  const state = () => [rt.getMobileDisplayMode(ptyId), sizes.get(ptyId)] as const
  return { ptyId, rt, sizes, sub, unsub, claim, reopen, state, resizes: () => resizes }
}
describe('desktop Restore hold vs explicit mobile reopen', () => {
  it('enforces Restore hold, explicit open, desktop pin, soft-leave grace, and concurrent Restore race', async () => {
    vi.useFakeTimers()
    const [main, soft, race] = [mk('pty-1'), mk('pty-soft', 5_000), mk('pty-race')]
    try {
      await main.sub(PHONE)
      const n0 = main.resizes()
      expect([await main.claim(), main.resizes()]).toEqual([{ updated: true, applied: false }, n0])
      await main.rt.reclaimTerminalForDesktop('pty-1')
      const before = main.resizes()
      await main.reopen(PHONE)
      expect([main.resizes(), ...main.state()]).toEqual([before, 'desktop', DESKTOP])
      expect([(await main.claim()).applied, ...main.state()]).toEqual([true, 'auto', PHONE])
      await main.rt.reclaimTerminalForDesktop('pty-1')
      await main.reopen(PHONE, 'user')
      expect(main.state()).toEqual(['auto', PHONE])
      main.rt.setMobileDisplayMode('pty-1', 'desktop')
      await main.rt.applyMobileDisplayMode('pty-1')
      await main.rt.reclaimTerminalForDesktop('pty-1')
      const c2 = await main.claim()
      await main.reopen(PHONE, 'user')
      expect([c2.applied, ...main.state()]).toEqual([false, 'desktop', DESKTOP])
      await soft.sub(PHONE)
      await soft.rt.reclaimTerminalForDesktop('pty-soft')
      soft.unsub()
      const wide = { cols: 140, rows: 45 }
      soft.sizes.set('pty-soft', wide)
      soft.rt.recordRendererGeometry('pty-soft', 140, 45)
      await soft.sub(undefined, 'user')
      await soft.reopen(PHONE)
      const fitted = soft.state()
      await soft.reopen(undefined)
      soft.unsub()
      await vi.advanceTimersByTimeAsync(5_500)
      expect([...fitted, soft.sizes.get('pty-soft')]).toEqual(['auto', PHONE, wide])
      await race.sub(PHONE)
      const p = [race.rt.reclaimTerminalForDesktop('pty-race'), race.sub(PHONE, 'user')] as const
      const [ok] = await Promise.all(p)
      const held = race.rt.getAllTerminalFitOverrides().has('pty-race')
      const got = [ok, ...race.state(), race.rt.getDriver('pty-race'), held]
      expect(got).toEqual([false, 'auto', PHONE, { kind: 'mobile', clientId: 'phone-1' }, true])
    } finally {
      await Promise.all([main, soft, race].map((r) => r.rt.onPtyExit(r.ptyId, 0)))
      vi.useRealTimers()
    }
  })
})
