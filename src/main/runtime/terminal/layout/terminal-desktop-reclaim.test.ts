import { describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'

const DESKTOP = { cols: 120, rows: 40 }
const PHONE = { cols: 48, rows: 24 }

function mk(ptyId: string, ms?: number | null) {
  const store =
    ms === undefined
      ? undefined
      : partialRuntimeStore({ getSettings: () => ({ mobileAutoRestoreFitMs: ms }) })
  const rt = new OrcaRuntimeService(store)
  let resizeCount = 0
  const sizes = new Map([[ptyId, DESKTOP]])
  const yes = () => true
  rt.setPtyController({
    write: yes,
    kill: yes,
    resize: (id, cols, rows) => ((resizeCount += 1), sizes.set(id, { cols, rows }), true),
    getSize: (id) => sizes.get(id) ?? DESKTOP,
    getForegroundProcess: async () => 'bash'
  })
  rt.registerPty(ptyId, 'wt-1')
  rt.recordRendererGeometry(ptyId, DESKTOP.cols, DESKTOP.rows)
  const sub = (vp: typeof PHONE | undefined, intent?: 'user') =>
    rt.handleMobileSubscribe(ptyId, 'phone-1', vp, intent ? { intent } : undefined)
  const unsub = () => rt.handleMobileUnsubscribe(ptyId, 'phone-1')
  const reopen = (vp: typeof PHONE | undefined, intent?: 'user') => (unsub(), sub(vp, intent))
  const state = () => [rt.getMobileDisplayMode(ptyId), sizes.get(ptyId)] as const
  return { ptyId, rt, sizes, sub, unsub, reopen, state, resizes: () => resizeCount }
}

describe('desktop Restore hold vs explicit mobile reopen', () => {
  it('enforces Restore hold, explicit open, desktop pin, soft-leave grace, and concurrent Restore race', async () => {
    vi.useFakeTimers()
    const [main, soft, race] = [mk('pty-1'), mk('pty-soft', 5_000), mk('pty-race')]
    try {
      await main.sub(PHONE)
      await main.rt.reclaimTerminalForDesktop('pty-1')
      const beforePassive = main.resizes()
      await main.reopen(PHONE)
      expect([main.resizes(), ...main.state()]).toEqual([beforePassive, 'desktop', DESKTOP])
      await main.reopen(PHONE, 'user')
      expect(main.state()).toEqual(['auto', PHONE])
      main.rt.setMobileDisplayMode('pty-1', 'desktop')
      await main.rt.applyMobileDisplayMode('pty-1')
      await main.rt.reclaimTerminalForDesktop('pty-1')
      await main.reopen(PHONE, 'user')
      expect(main.state()).toEqual(['desktop', DESKTOP])

      await soft.sub(PHONE)
      await soft.rt.reclaimTerminalForDesktop('pty-soft')
      soft.unsub()
      soft.sizes.set('pty-soft', { cols: 140, rows: 45 })
      soft.rt.recordRendererGeometry('pty-soft', 140, 45)
      await soft.sub(undefined, 'user')
      expect(soft.rt.getMobileDisplayMode('pty-soft')).toBe('auto')
      await soft.reopen(PHONE)
      expect(soft.sizes.get('pty-soft')).toEqual(PHONE)
      await soft.reopen(undefined)
      soft.unsub()
      await vi.advanceTimersByTimeAsync(5_500)
      expect(soft.sizes.get('pty-soft')).toEqual({ cols: 140, rows: 45 })

      await race.sub(PHONE)
      const [ok] = await Promise.all([
        race.rt.reclaimTerminalForDesktop('pty-race'),
        race.sub(PHONE, 'user')
      ])
      const held = race.rt.getAllTerminalFitOverrides().has('pty-race')
      const got = [ok, ...race.state(), race.rt.getDriver('pty-race'), held]
      expect(got).toEqual([false, 'auto', PHONE, { kind: 'mobile', clientId: 'phone-1' }, true])
    } finally {
      await Promise.all([main, soft, race].map((r) => r.rt.onPtyExit(r.ptyId, 0)))
      vi.useRealTimers()
    }
  })
})
