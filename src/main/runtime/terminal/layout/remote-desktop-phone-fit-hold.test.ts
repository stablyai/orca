import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PTY_A, setupMainOwnedWorkspace } from './main-owned-workspace-runtime-fixture'

async function heldPhoneFitWithDesktopViewer(mobileAutoRestoreFitMs?: number) {
  const { runtime } = await setupMainOwnedWorkspace({ mobileAutoRestoreFitMs })
  const sizes = new Map([[PTY_A, { cols: 120, rows: 32 }]])
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    resize: (ptyId, cols, rows) => {
      sizes.set(ptyId, { cols, rows })
      return true
    },
    getSize: (ptyId) => sizes.get(ptyId) ?? null
  })
  await runtime.updateRemoteDesktopViewer(PTY_A, 'desk-stream', 'desk', 120, 32)
  await runtime.handleMobileSubscribe(PTY_A, 'phone', { cols: 45, rows: 20 })
  runtime.setMobileDisplayMode(PTY_A, 'auto')
  await runtime.applyMobileDisplayMode(PTY_A)
  expect(sizes.get(PTY_A)).toEqual({ cols: 45, rows: 20 })
  return { runtime, size: () => sizes.get(PTY_A) }
}

describe('phone fit hold with a remote desktop viewer attached', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps an indefinite hold through phone departure and passive desktop updates until Restore', async () => {
    const { runtime, size } = await heldPhoneFitWithDesktopViewer()

    runtime.handleMobileUnsubscribe(PTY_A, 'phone')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(size()).toEqual({ cols: 45, rows: 20 })

    await runtime.handleMobileSubscribe(PTY_A, 'phone', { cols: 45, rows: 20 })
    expect(runtime.getMobileDisplayMode(PTY_A)).toBe('auto')
    runtime.onClientDisconnected('phone')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(size()).toEqual({ cols: 45, rows: 20 })

    await runtime.refreshRemoteDesktopViewer(PTY_A, 'desk', 130, 40)
    await runtime.unregisterRemoteDesktopViewer(PTY_A, 'desk-stream')
    await runtime.updateRemoteDesktopViewer(PTY_A, 'desk-stream-2', 'desk', 130, 40, false)
    expect(size()).toEqual({ cols: 45, rows: 20 })

    expect(await runtime.reclaimTerminalForDesktop(PTY_A)).toBe(true)
    expect(size()).toEqual({ cols: 130, rows: 40 })
  })

  it('gives a finite hold back when its window ends, not at soft-leave', async () => {
    const { runtime, size } = await heldPhoneFitWithDesktopViewer(5_000)

    runtime.handleMobileUnsubscribe(PTY_A, 'phone')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(size()).toEqual({ cols: 45, rows: 20 })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(size()).toEqual({ cols: 120, rows: 32 })
  })

  it('gives a finite hold back when the phone disconnects inside its window', async () => {
    const { runtime, size } = await heldPhoneFitWithDesktopViewer(5_000)

    runtime.handleMobileUnsubscribe(PTY_A, 'phone')
    await vi.advanceTimersByTimeAsync(1_000)
    runtime.onClientDisconnected('phone')
    await vi.advanceTimersByTimeAsync(100)
    expect(size()).toEqual({ cols: 120, rows: 32 })
  })
})
