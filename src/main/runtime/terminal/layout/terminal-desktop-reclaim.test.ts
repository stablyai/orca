import { describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'

const DESKTOP = { cols: 120, rows: 40 }
const PHONE = { cols: 48, rows: 24 }

function createRuntime(ptyId: string, autoRestoreFitMs?: number | null) {
  const runtime = new OrcaRuntimeService(
    autoRestoreFitMs === undefined
      ? undefined
      : partialRuntimeStore({ getSettings: () => ({ mobileAutoRestoreFitMs: autoRestoreFitMs }) })
  )
  let resizeCount = 0
  const sizes = new Map([[ptyId, DESKTOP]])
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    resize: (id, cols, rows) => ((resizeCount += 1), sizes.set(id, { cols, rows }), true),
    getSize: (id) => sizes.get(id) ?? DESKTOP,
    getForegroundProcess: async () => 'bash'
  })
  runtime.registerPty(ptyId, 'wt-1')
  runtime.recordRendererGeometry(ptyId, DESKTOP.cols, DESKTOP.rows)
  return {
    ptyId,
    runtime,
    sizes,
    sub: (vp: typeof PHONE | undefined, intent?: 'user') =>
      runtime.handleMobileSubscribe(ptyId, 'phone-1', vp, intent ? { intent } : undefined),
    unsub: () => runtime.handleMobileUnsubscribe(ptyId, 'phone-1'),
    state: () => [runtime.getMobileDisplayMode(ptyId), sizes.get(ptyId)] as const,
    getResizeCount: () => resizeCount
  }
}

describe('desktop Restore hold vs explicit mobile reopen', () => {
  it('enforces Restore hold, explicit open, desktop pin, soft-leave grace, and concurrent Restore race', async () => {
    vi.useFakeTimers()
    const [main, soft, race] = [
      createRuntime('pty-1'),
      createRuntime('pty-soft', 5_000),
      createRuntime('pty-race')
    ]
    try {
      await main.sub(PHONE)
      await main.runtime.reclaimTerminalForDesktop('pty-1')
      const beforePassive = main.getResizeCount()
      main.unsub()
      await main.sub(PHONE)
      expect([main.getResizeCount(), ...main.state()]).toEqual([beforePassive, 'desktop', DESKTOP])
      main.unsub()
      await main.sub(PHONE, 'user')
      expect(main.state()).toEqual(['auto', PHONE])
      main.runtime.setMobileDisplayMode('pty-1', 'desktop')
      await main.runtime.applyMobileDisplayMode('pty-1')
      await main.runtime.reclaimTerminalForDesktop('pty-1')
      main.unsub()
      await main.sub(PHONE, 'user')
      expect(main.state()).toEqual(['desktop', DESKTOP])

      await soft.sub(PHONE)
      await soft.runtime.reclaimTerminalForDesktop('pty-soft')
      soft.unsub()
      soft.sizes.set('pty-soft', { cols: 140, rows: 45 })
      soft.runtime.recordRendererGeometry('pty-soft', 140, 45)
      await soft.sub(undefined, 'user')
      expect(soft.runtime.getMobileDisplayMode('pty-soft')).toBe('auto')
      soft.unsub()
      await soft.sub(PHONE)
      expect(soft.sizes.get('pty-soft')).toEqual(PHONE)
      soft.unsub()
      await soft.sub(undefined)
      soft.unsub()
      await vi.advanceTimersByTimeAsync(5_500)
      expect(soft.sizes.get('pty-soft')).toEqual({ cols: 140, rows: 45 })

      await race.sub(PHONE)
      const [reclaimed] = await Promise.all([
        race.runtime.reclaimTerminalForDesktop('pty-race'),
        race.sub(PHONE, 'user')
      ])
      expect([reclaimed, ...race.state(), race.runtime.getDriver('pty-race')]).toEqual([
        false,
        'auto',
        PHONE,
        { kind: 'mobile', clientId: 'phone-1' }
      ])
      expect(race.runtime.getAllTerminalFitOverrides().has('pty-race')).toBe(true)
    } finally {
      await Promise.all([main, soft, race].map((r) => r.runtime.onPtyExit(r.ptyId, 0)))
      vi.useRealTimers()
    }
  })
})
