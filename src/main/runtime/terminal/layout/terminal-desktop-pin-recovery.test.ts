import { expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import {
  LEAF_A,
  PTY_A,
  TAB_ID,
  setupMainOwnedWorkspace
} from './main-owned-workspace-runtime-fixture'

it('keeps a successful Desktop restore authoritative over an earlier failed restore', async () => {
  const runtime = new OrcaRuntimeService()
  let size = { cols: 120, rows: 40 }
  let failNextResize = false
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => size,
    resize: (_id, cols, rows) => {
      if (failNextResize) {
        failNextResize = false
        return false
      }
      size = { cols, rows }
      return true
    }
  })
  runtime.registerPty('pty-1', 'wt-1')
  try {
    await runtime.handleMobileSubscribe('pty-1', 'phone', { cols: 48, rows: 24 })
    runtime.setMobileDisplayMode('pty-1', 'desktop')
    failNextResize = true
    await Promise.all([
      runtime.mobileTookFloor('pty-1', 'phone'),
      runtime.mobileTookFloor('pty-1', 'phone')
    ])
    expect([runtime.getMobileDisplayMode('pty-1'), size]).toEqual([
      'desktop',
      { cols: 120, rows: 40 }
    ])
    runtime.setMobileDisplayMode('pty-1', 'auto')
    await runtime.applyMobileDisplayMode('pty-1')
    expect([runtime.getMobileDisplayMode('pty-1'), size]).toEqual(['auto', { cols: 48, rows: 24 }])
  } finally {
    await runtime.onPtyExit('pty-1', 0)
  }
})

it('restores a pending Desktop pin after the last passive viewer leaves and still permits Auto', async () => {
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
    runtime.handleMobileUnsubscribe('pty-1', 'phone')
    await vi.advanceTimersByTimeAsync(100)
    await runtime.handleMobileSubscribe('pty-1', 'phone', { cols: 48, rows: 24 })
    await vi.advanceTimersByTimeAsync(6000)
    expect(size).toEqual({ cols: 48, rows: 24 })
    runtime.handleMobileUnsubscribe('pty-1', 'phone')
    await vi.advanceTimersByTimeAsync(6000)
    expect([runtime.getMobileDisplayMode('pty-1'), size]).toEqual([
      'desktop',
      { cols: 120, rows: 40 }
    ])
    await runtime.handleMobileSubscribe('pty-1', 'phone', { cols: 48, rows: 24 })
    runtime.setMobileDisplayMode('pty-1', 'auto')
    await runtime.applyMobileDisplayMode('pty-1')
    expect([runtime.getMobileDisplayMode('pty-1'), size]).toEqual(['auto', { cols: 48, rows: 24 }])
  } finally {
    await runtime.onPtyExit('pty-1', 0)
    vi.useRealTimers()
  }
})

it('retries a refused saved-grid Desktop restore through overlapping input without losing its floor', async () => {
  const { runtime, session, setSession } = await setupMainOwnedWorkspace()
  const saved = session()
  setSession({
    ...saved,
    terminalLayoutsByTabId: {
      ...saved.terminalLayoutsByTabId,
      [TAB_ID]: {
        ...saved.terminalLayoutsByTabId[TAB_ID],
        lastGridsByLeafId: {
          [LEAF_A]: { cols: 48, rows: 24, desktopBeforePhone: { cols: 120, rows: 40 } }
        }
      }
    }
  })
  let size = { cols: 48, rows: 24 }
  let refused = 3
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
  try {
    await runtime.updateRemoteDesktopViewer(PTY_A, 'board', 'dashboard-preview:board', 118, 35)
    await runtime.handleMobileSubscribe(PTY_A, 'phone', { cols: 48, rows: 24 })
    runtime.setMobileDisplayMode(PTY_A, 'desktop')
    expect(await runtime.applyMobileDisplayMode(PTY_A)).toBe(false)
    const first = runtime.mobileTookFloor(PTY_A, 'phone')
    const secondViewer = runtime.updateRemoteDesktopViewer(
      PTY_A,
      'B',
      'dashboard-preview:B',
      119,
      36
    )
    const second = runtime.mobileTookFloor(PTY_A, 'phone')
    const thirdViewer = runtime.updateRemoteDesktopViewer(
      PTY_A,
      'C',
      'dashboard-preview:C',
      144,
      42
    )
    const third = runtime.mobileTookFloor(PTY_A, 'phone')
    await Promise.all([first, second, third, secondViewer, thirdViewer])
    expect([runtime.getDriver(PTY_A), runtime.getMobileDisplayMode(PTY_A), size]).toEqual([
      { kind: 'mobile', clientId: 'phone' },
      'desktop',
      { cols: 144, rows: 42 }
    ])
  } finally {
    runtime.intentionalPtyStops.mark(PTY_A, 'reversible', null)
    await runtime.onPtyExit(PTY_A, 0)
  }
})

it.each(['measurement', 'released fit', 'queued refit', 'queued release'])(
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
      runtime.handleMobileUnsubscribe('pty-1', 'phone')
      await Promise.all(pendingLayouts)
      if (ordering === 'released fit') {
        await runtime.mobileTookFloor('pty-1', 'phone')
        await vi.advanceTimersByTimeAsync(1000)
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

it('retains a refused pinned restore baseline across a passive resubscribe without renderer geometry', async () => {
  const runtime = new OrcaRuntimeService()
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
    runtime.setMobileDisplayMode('pty-1', 'desktop')
    refused = 2
    await runtime.applyMobileDisplayMode('pty-1')
    await runtime.handleMobileSubscribe('pty-1', 'phone', { cols: 48, rows: 24 })
    expect([
      await runtime.reclaimTerminalForDesktop('pty-1'),
      runtime.getDriver('pty-1'),
      runtime.getTerminalFitOverride('pty-1')?.previousCols
    ]).toEqual([false, { kind: 'desktop' }, 120])
    await runtime.mobileTookFloor('pty-1', 'phone')
    expect([runtime.getMobileDisplayMode('pty-1'), size]).toEqual([
      'desktop',
      { cols: 120, rows: 40 }
    ])
  } finally {
    await runtime.onPtyExit('pty-1', 0)
  }
})
