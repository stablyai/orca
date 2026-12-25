import { expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'

it.each(['measurement', 'released fit', 'queued refit', 'queued release', 'legacy fit', 'hold'])(
  'keeps a newer desktop grid after a pending restore sees %s',
  async (ordering) => {
    vi.useFakeTimers()
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({ getSettings: () => ({ mobileAutoRestoreFitMs: 5000 }) })
    )
    let size = { cols: 120, rows: 40 }
    let refused = 0
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      getSize: () => size,
      resize: (_, cols, rows) => {
        if (refused > 0) {
          refused -= 1
          return false
        }
        size = { cols, rows }
        return true
      }
    })
    runtime.registerPty('pty-1', 'wt-1')
    try {
      await runtime.handleMobileSubscribe('pty-1', 'phone', { cols: 48, rows: 24 })
      refused = 2
      runtime.setMobileDisplayMode('pty-1', 'desktop')
      await runtime.applyMobileDisplayMode('pty-1')
      await runtime.mobileTookFloor('pty-1', 'phone')
      if (ordering === 'hold') {
        runtime.setMobileDisplayMode('pty-1', 'auto')
        refused = 1
        expect(await runtime.reclaimTerminalForDesktop('pty-1')).toBe(false)
      }
      const queuedRefit = ordering === 'queued refit' || ordering === 'queued release'
      const pendingLayouts: Promise<unknown>[] = []
      if (queuedRefit) {
        runtime.setMobileDisplayMode('pty-1', 'auto')
        pendingLayouts.push(runtime.updateMobileViewport('pty-1', 'phone', { cols: 50, rows: 25 }))
        if (ordering === 'queued release') {
          runtime.setMobileDisplayMode('pty-1', 'desktop')
          pendingLayouts.push(runtime.applyMobileDisplayMode('pty-1'))
          runtime.setMobileDisplayMode('pty-1', 'auto')
        }
        pendingLayouts.push(runtime.updateMobileViewport('pty-1', 'phone', { cols: 52, rows: 26 }))
      }
      if (ordering === 'legacy fit') {
        await runtime.updateRemoteDesktopViewer('pty-1', 'desk', 'dashboard-preview:desk', 118, 35)
      }
      runtime.handleMobileUnsubscribe('pty-1', 'phone')
      await Promise.all(pendingLayouts)
      if (ordering === 'released fit') {
        await runtime.mobileTookFloor('pty-1', 'phone')
        await vi.advanceTimersByTimeAsync(1000)
      }
      if (ordering === 'legacy fit') {
        await runtime.resizeForClient('pty-1', 'mobile-fit', 'new-phone', 60, 26)
        await vi.advanceTimersByTimeAsync(6000)
        expect([size, runtime.getTerminalFitOverride('pty-1')?.clientId]).toEqual([
          { cols: 60, rows: 26 },
          'new-phone'
        ])
        return
      }
      expect(await runtime.updateDesktopViewport('pty-1', { cols: 144, rows: 42 })).toBe(true)
      await vi.advanceTimersByTimeAsync(6000)
      expect([runtime.getMobileDisplayMode('pty-1'), size]).toEqual([
        queuedRefit ? 'auto' : 'desktop',
        { cols: 144, rows: 42 }
      ])
    } finally {
      await runtime.onPtyExit('pty-1', 0)
      vi.useRealTimers()
    }
  }
)

it('keeps a committed phone input floor over an older Restore while preserving Desktop width', async () => {
  const runtime = new OrcaRuntimeService()
  let size = { cols: 120, rows: 40 }
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => size,
    resize: (_id, cols, rows) => {
      size = { cols, rows }
      return true
    }
  })
  runtime.registerPty('pty-1', 'wt-1')
  try {
    await runtime.handleMobileSubscribe('pty-1', 'phone', { cols: 48, rows: 24 })
    runtime.setMobileDisplayMode('pty-1', 'desktop')
    await runtime.applyMobileDisplayMode('pty-1')
    const olderRestore = runtime.reclaimTerminalForDesktop('pty-1')
    await runtime.mobileTookFloor('pty-1', 'phone')
    expect([
      await olderRestore,
      runtime.getDriver('pty-1'),
      runtime.getMobileDisplayMode('pty-1'),
      size
    ]).toEqual([false, { kind: 'mobile', clientId: 'phone' }, 'desktop', { cols: 120, rows: 40 }])

    const retry = runtime.reclaimTerminalForDesktop('pty-1')
    runtime.beginMobileInputFloor('pty-1', 'phone')?.rollback()
    expect([await retry, runtime.getDriver('pty-1')]).toEqual([true, { kind: 'desktop' }])
  } finally {
    await runtime.onPtyExit('pty-1', 0)
  }
})
