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

      // Desktop Restore reclaims width and holds desktop mode across passive resubscribes (#28487).
      await runtime.reclaimTerminalForDesktop('pty-1')
      expect(runtime.getMobileDisplayMode('pty-1')).toBe('desktop')
      expect(sizes.get('pty-1')).toEqual({ cols: 120, rows: 40 })

      const resizesBeforePassive = resizes.length
      runtime.handleMobileUnsubscribe('pty-1', 'phone-1')
      await runtime.handleMobileSubscribe('pty-1', 'phone-1', { cols: 48, rows: 24 })
      expect(runtime.getMobileDisplayMode('pty-1')).toBe('desktop')
      expect(resizes.length).toBe(resizesBeforePassive)
      expect(sizes.get('pty-1')).toEqual({ cols: 120, rows: 40 })

      // Explicit mobile open/switch clears the desktop Restore hold back to auto and refits.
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

  it('restores desktop width on later unsubscribe after explicit reopen during 250ms soft-leave grace', async () => {
    vi.useFakeTimers()
    const { runtime, sizes } = await createRuntime({ autoRestoreFitMs: 5_000 })
    sizes.set('pty-soft', { cols: 120, rows: 40 })
    runtime.registerPty('pty-soft', 'wt-1')
    runtime.recordRendererGeometry('pty-soft', 120, 40)

    try {
      await runtime.handleMobileSubscribe('pty-soft', 'phone-1', { cols: 48, rows: 24 })
      await runtime.reclaimTerminalForDesktop('pty-soft')
      expect(sizes.get('pty-soft')).toEqual({ cols: 120, rows: 40 })

      // Unsubscribe starts 250ms soft-leave grace; explicit reopen inside grace must mark phone-fit and capture desktop baseline.
      runtime.handleMobileUnsubscribe('pty-soft', 'phone-1')
      await runtime.handleMobileSubscribe(
        'pty-soft',
        'phone-1',
        { cols: 48, rows: 24 },
        { intent: 'user' }
      )
      expect(runtime.getMobileDisplayMode('pty-soft')).toBe('auto')
      expect(sizes.get('pty-soft')).toEqual({ cols: 48, rows: 24 })

      // Later unsubscribe must schedule and execute desktop-width restore instead of stranding at 48 cols.
      runtime.handleMobileUnsubscribe('pty-soft', 'phone-1')
      await vi.advanceTimersByTimeAsync(5_500)
      expect(sizes.get('pty-soft')).toEqual({ cols: 120, rows: 40 })
    } finally {
      await runtime.onPtyExit('pty-soft', 0)
      vi.useRealTimers()
    }
  })

  it('marks phone-fit and restores desktop width when unmeasured explicit reopen measures inside soft-leave grace', async () => {
    vi.useFakeTimers()
    const { runtime, sizes } = await createRuntime({ autoRestoreFitMs: 5_000 })
    sizes.set('pty-unmeasured', { cols: 120, rows: 40 })
    runtime.registerPty('pty-unmeasured', 'wt-1')
    runtime.recordRendererGeometry('pty-unmeasured', 120, 40)

    try {
      await runtime.handleMobileSubscribe('pty-unmeasured', 'phone-1', { cols: 48, rows: 24 })
      await runtime.reclaimTerminalForDesktop('pty-unmeasured')
      expect(sizes.get('pty-unmeasured')).toEqual({ cols: 120, rows: 40 })

      // Explicit open arrives before WebView viewport measurement, clearing the Restore hold with wasResizedToPhone: false.
      runtime.handleMobileUnsubscribe('pty-unmeasured', 'phone-1')
      await runtime.handleMobileSubscribe('pty-unmeasured', 'phone-1', undefined, {
        intent: 'user'
      })
      expect(runtime.getMobileDisplayMode('pty-unmeasured')).toBe('auto')

      // Measured resubscribe arrives within 250ms soft-leave grace and fits to phone width.
      runtime.handleMobileUnsubscribe('pty-unmeasured', 'phone-1')
      await runtime.handleMobileSubscribe('pty-unmeasured', 'phone-1', { cols: 48, rows: 24 })
      expect(sizes.get('pty-unmeasured')).toEqual({ cols: 48, rows: 24 })

      // Subsequent unsubscribe must still restore desktop width.
      runtime.handleMobileUnsubscribe('pty-unmeasured', 'phone-1')
      await vi.advanceTimersByTimeAsync(5_500)
      expect(sizes.get('pty-unmeasured')).toEqual({ cols: 120, rows: 40 })
    } finally {
      await runtime.onPtyExit('pty-unmeasured', 0)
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
      expect(sizes.get('pty-race')).toEqual({ cols: 48, rows: 24 })

      // Start Restore, then overlap with an explicit mobile reopen before the reclaim completes.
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

  it('preserves an explicit mobile Switch to desktop choice across explicit mobile reopens', async () => {
    const { runtime, resizes, sizes } = await createRuntime()
    sizes.set('pty-2', { cols: 120, rows: 40 })
    runtime.registerPty('pty-2', 'wt-1')
    runtime.recordRendererGeometry('pty-2', 120, 40)

    try {
      await runtime.handleMobileSubscribe('pty-2', 'phone-1', { cols: 48, rows: 24 })
      expect(sizes.get('pty-2')).toEqual({ cols: 48, rows: 24 })

      // User explicitly switches to desktop display mode on mobile.
      runtime.setMobileDisplayMode('pty-2', 'desktop')
      await runtime.applyMobileDisplayMode('pty-2')
      expect(runtime.getMobileDisplayMode('pty-2')).toBe('desktop')
      expect(sizes.get('pty-2')).toEqual({ cols: 120, rows: 40 })

      // Reopening explicitly on mobile must respect the user's explicit desktop pin, even if desktop Restore also ran.
      await runtime.reclaimTerminalForDesktop('pty-2')
      const resizesBeforeReopen = resizes.length
      runtime.handleMobileUnsubscribe('pty-2', 'phone-1')
      await runtime.handleMobileSubscribe(
        'pty-2',
        'phone-1',
        { cols: 48, rows: 24 },
        { intent: 'user' }
      )
      expect(runtime.getMobileDisplayMode('pty-2')).toBe('desktop')
      expect(resizes.length).toBe(resizesBeforeReopen)
      expect(sizes.get('pty-2')).toEqual({ cols: 120, rows: 40 })
    } finally {
      await runtime.onPtyExit('pty-2', 0)
    }
  })

  it('keeps headless host terminals passive in desktop mode across Restore and explicit mobile open', async () => {
    const { runtime, resizes, sizes } = await createRuntime({ headless: true })
    sizes.set('pty-3', { cols: 120, rows: 40 })
    runtime.registerPty('pty-3', 'wt-1')

    try {
      await runtime.handleMobileSubscribe(
        'pty-3',
        'phone-1',
        { cols: 48, rows: 24 },
        { intent: 'user' }
      )
      expect(runtime.getMobileDisplayMode('pty-3')).toBe('desktop')
      expect(resizes).toEqual([])

      await runtime.reclaimTerminalForDesktop('pty-3')
      runtime.handleMobileUnsubscribe('pty-3', 'phone-1')
      await runtime.handleMobileSubscribe(
        'pty-3',
        'phone-1',
        { cols: 48, rows: 24 },
        { intent: 'user' }
      )
      expect(runtime.getMobileDisplayMode('pty-3')).toBe('desktop')
      expect(resizes).toEqual([])
      expect(sizes.get('pty-3')).toEqual({ cols: 120, rows: 40 })
    } finally {
      await runtime.onPtyExit('pty-3', 0)
    }
  })
})
