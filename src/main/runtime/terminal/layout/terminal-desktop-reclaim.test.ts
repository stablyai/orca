import { describe, expect, it, vi } from 'vitest'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { OrcaRuntimeService } from '../../orca-runtime'

async function createRuntime(options?: { headless?: boolean; autoRestoreFitMs?: number | null }) {
  const store =
    options?.autoRestoreFitMs !== undefined
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only reads mobileAutoRestoreFitMs via store.getSettings().
        ({
          getSettings: () => ({ mobileAutoRestoreFitMs: options.autoRestoreFitMs })
        } as unknown as ConstructorParameters<typeof OrcaRuntimeService>[0])
      : undefined
  const runtime = new OrcaRuntimeService(store)
  if (options?.headless) {
    await runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
  }
  const resizes: { ptyId: string; cols: number; rows: number }[] = []
  const sizes = new Map<string, { cols: number; rows: number }>()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    resize: (ptyId, cols, rows) => {
      resizes.push({ ptyId, cols, rows })
      sizes.set(ptyId, { cols, rows })
      return true
    },
    getSize: (ptyId) => sizes.get(ptyId) ?? { cols: 120, rows: 40 },
    getForegroundProcess: async () => 'bash'
  })
  return { runtime, resizes, sizes }
}

describe('desktop Restore hold vs explicit mobile reopen', () => {
  it('keeps passive resubscribes in desktop mode after Restore, then clears the hold on explicit user open', async () => {
    const { runtime, resizes, sizes } = await createRuntime()
    sizes.set('pty-1', { cols: 120, rows: 40 })
    runtime.registerPty('pty-1', 'wt-1')
    runtime.recordRendererGeometry('pty-1', 120, 40)

    try {
      await runtime.handleMobileSubscribe('pty-1', 'phone-1', { cols: 48, rows: 24 })
      expect(runtime.getMobileDisplayMode('pty-1')).toBe('auto')
      expect(sizes.get('pty-1')).toEqual({ cols: 48, rows: 24 })

      await runtime.reclaimTerminalForDesktop('pty-1')
      expect(runtime.getMobileDisplayMode('pty-1')).toBe('desktop')
      expect(sizes.get('pty-1')).toEqual({ cols: 120, rows: 40 })

      const resizesBeforePassive = resizes.length
      runtime.handleMobileUnsubscribe('pty-1', 'phone-1')
      await runtime.handleMobileSubscribe('pty-1', 'phone-1', { cols: 48, rows: 24 })
      expect(runtime.getMobileDisplayMode('pty-1')).toBe('desktop')
      expect(resizes.length).toBe(resizesBeforePassive)
      expect(sizes.get('pty-1')).toEqual({ cols: 120, rows: 40 })

      runtime.handleMobileUnsubscribe('pty-1', 'phone-1')
      await runtime.handleMobileSubscribe(
        'pty-1',
        'phone-1',
        { cols: 48, rows: 24 },
        { intent: 'user' }
      )
      expect(runtime.getMobileDisplayMode('pty-1')).toBe('auto')
      expect(sizes.get('pty-1')).toEqual({ cols: 48, rows: 24 })
    } finally {
      await runtime.onPtyExit('pty-1', 0)
    }
  })

  it('captures fresh desktop width and restores on later unsubscribe after explicit reopen inside 250ms soft-leave grace', async () => {
    vi.useFakeTimers()
    const { runtime, sizes } = await createRuntime({ autoRestoreFitMs: 5_000 })
    sizes.set('pty-soft', { cols: 120, rows: 40 })
    runtime.registerPty('pty-soft', 'wt-1')
    runtime.recordRendererGeometry('pty-soft', 120, 40)

    try {
      await runtime.handleMobileSubscribe('pty-soft', 'phone-1', { cols: 48, rows: 24 })
      await runtime.reclaimTerminalForDesktop('pty-soft')
      expect(sizes.get('pty-soft')).toEqual({ cols: 120, rows: 40 })

      runtime.handleMobileUnsubscribe('pty-soft', 'phone-1')
      // Desktop resizes while phone is in soft-leave grace; explicit reopen must capture the new width.
      sizes.set('pty-soft', { cols: 140, rows: 45 })
      runtime.recordRendererGeometry('pty-soft', 140, 45)

      await runtime.handleMobileSubscribe('pty-soft', 'phone-1', undefined, { intent: 'user' })
      expect(runtime.getMobileDisplayMode('pty-soft')).toBe('auto')

      runtime.handleMobileUnsubscribe('pty-soft', 'phone-1')
      await runtime.handleMobileSubscribe('pty-soft', 'phone-1', { cols: 48, rows: 24 })
      expect(sizes.get('pty-soft')).toEqual({ cols: 48, rows: 24 })

      runtime.handleMobileUnsubscribe('pty-soft', 'phone-1')
      await vi.advanceTimersByTimeAsync(5_500)
      expect(sizes.get('pty-soft')).toEqual({ cols: 140, rows: 45 })
    } finally {
      await runtime.onPtyExit('pty-soft', 0)
      vi.useRealTimers()
    }
  })

  it('does not clobber mobile driver or phone fit when explicit reopen overlaps an in-flight Restore', async () => {
    const { runtime, sizes } = await createRuntime()
    sizes.set('pty-race', { cols: 120, rows: 40 })
    runtime.registerPty('pty-race', 'wt-1')
    runtime.recordRendererGeometry('pty-race', 120, 40)

    try {
      await runtime.handleMobileSubscribe('pty-race', 'phone-1', { cols: 48, rows: 24 })
      const reclaimPromise = runtime.reclaimTerminalForDesktop('pty-race')
      const reopenPromise = runtime.handleMobileSubscribe(
        'pty-race',
        'phone-1',
        { cols: 48, rows: 24 },
        { intent: 'user' }
      )
      const [reclaimed] = await Promise.all([reclaimPromise, reopenPromise])

      expect(reclaimed).toBe(false)
      expect(runtime.getMobileDisplayMode('pty-race')).toBe('auto')
      expect(runtime.getDriver('pty-race')).toEqual({ kind: 'mobile', clientId: 'phone-1' })
      expect(sizes.get('pty-race')).toEqual({ cols: 48, rows: 24 })
      expect(runtime.getAllTerminalFitOverrides().has('pty-race')).toBe(true)
    } finally {
      await runtime.onPtyExit('pty-race', 0)
    }
  })

  it('preserves explicit mobile desktop pin and keeps headless hosts passive across explicit reopens', async () => {
    const desktop = await createRuntime()
    desktop.sizes.set('pty-pin', { cols: 120, rows: 40 })
    desktop.runtime.registerPty('pty-pin', 'wt-1')
    desktop.runtime.recordRendererGeometry('pty-pin', 120, 40)

    const headless = await createRuntime({ headless: true })
    headless.sizes.set('pty-headless', { cols: 120, rows: 40 })
    headless.runtime.registerPty('pty-headless', 'wt-1')

    try {
      await desktop.runtime.handleMobileSubscribe('pty-pin', 'phone-1', { cols: 48, rows: 24 })
      desktop.runtime.setMobileDisplayMode('pty-pin', 'desktop')
      await desktop.runtime.applyMobileDisplayMode('pty-pin')
      await desktop.runtime.reclaimTerminalForDesktop('pty-pin')

      const resizesBefore = desktop.resizes.length
      desktop.runtime.handleMobileUnsubscribe('pty-pin', 'phone-1')
      await desktop.runtime.handleMobileSubscribe(
        'pty-pin',
        'phone-1',
        { cols: 48, rows: 24 },
        { intent: 'user' }
      )
      expect(desktop.runtime.getMobileDisplayMode('pty-pin')).toBe('desktop')
      expect(desktop.resizes.length).toBe(resizesBefore)
      expect(desktop.sizes.get('pty-pin')).toEqual({ cols: 120, rows: 40 })

      await headless.runtime.handleMobileSubscribe(
        'pty-headless',
        'phone-1',
        { cols: 48, rows: 24 },
        { intent: 'user' }
      )
      await headless.runtime.reclaimTerminalForDesktop('pty-headless')
      headless.runtime.handleMobileUnsubscribe('pty-headless', 'phone-1')
      await headless.runtime.handleMobileSubscribe(
        'pty-headless',
        'phone-1',
        { cols: 48, rows: 24 },
        { intent: 'user' }
      )
      expect(headless.runtime.getMobileDisplayMode('pty-headless')).toBe('desktop')
      expect(headless.resizes).toEqual([])
    } finally {
      await desktop.runtime.onPtyExit('pty-pin', 0)
      await headless.runtime.onPtyExit('pty-headless', 0)
    }
  })
})
