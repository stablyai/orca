import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PTY_A, setupMainOwnedWorkspace } from './main-owned-workspace-runtime-fixture'

describe('mobile unsubscribe fit hold with passive remote desktop viewer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps phone fit and auto display mode across soft-leave grace and disconnect until explicit reclaim', async () => {
    const { runtime } = await setupMainOwnedWorkspace()
    const ptySizes = new Map<string, { cols: number; rows: number }>([
      [PTY_A, { cols: 120, rows: 32 }]
    ])
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      resize: (ptyId, cols, rows) => {
        ptySizes.set(ptyId, { cols, rows })
        return true
      },
      getSize: (ptyId) => ptySizes.get(ptyId) ?? null
    })

    await runtime.updateRemoteDesktopViewer(PTY_A, 'sub-a', 'viewer-a', 120, 32)
    await runtime.handleMobileSubscribe(PTY_A, 'client-a', { cols: 45, rows: 20 })
    expect(runtime.getMobileDisplayMode(PTY_A)).toBe('desktop')

    runtime.setMobileDisplayMode(PTY_A, 'auto')
    await runtime.applyMobileDisplayMode(PTY_A)
    expect(ptySizes.get(PTY_A)).toEqual({ cols: 45, rows: 20 })

    // Tab switch (250ms soft-leave grace) must not wipe phone fit override.
    runtime.handleMobileUnsubscribe(PTY_A, 'client-a')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ptySizes.get(PTY_A)).toEqual({ cols: 45, rows: 20 })

    await runtime.handleMobileSubscribe(PTY_A, 'client-a', { cols: 45, rows: 20 })
    expect(runtime.getMobileDisplayMode(PTY_A)).toBe('auto')
    expect(ptySizes.get(PTY_A)).toEqual({ cols: 45, rows: 20 })

    // Workspace exit / socket disconnect under indefinite hold also keeps phone fit until Restore.
    runtime.onClientDisconnected('client-a')
    expect(ptySizes.get(PTY_A)).toEqual({ cols: 45, rows: 20 })

    await runtime.handleMobileSubscribe(PTY_A, 'client-a', { cols: 45, rows: 20 })
    expect(runtime.getMobileDisplayMode(PTY_A)).toBe('auto')

    expect(await runtime.reclaimTerminalForDesktop(PTY_A)).toBe(true)
    expect(ptySizes.get(PTY_A)).toEqual({ cols: 120, rows: 32 })
  })
})
