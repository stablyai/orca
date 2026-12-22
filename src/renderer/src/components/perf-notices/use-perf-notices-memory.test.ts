// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

const { show, readSignals, off } = vi.hoisted(() => ({
  show: vi.fn(),
  readSignals: vi.fn(),
  off: ['disk-almost-full']
}))
vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      activeModal: 'none',
      settings: { perfNoticesOff: off }
    })
  }
}))
vi.mock('@/app-shell/chrome/desktop-window-chrome', () => ({
  isPairedWebClientWindow: () => false
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('./perf-notice-toast', () => ({ showPerfNotice: show, memorySaverHours: () => 1 }))

it('requests memory only when the disk notice is off', async () => {
  vi.useFakeTimers()
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  readSignals.mockResolvedValue({
    disk: null,
    memory: {
      availableBytes: 0,
      totalBytes: 16 * 1024 ** 3,
      swapTotalBytes: null,
      swapFreeBytes: null
    }
  })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { memory: { readPerfNoticeSignals: readSignals } }
  })
  const { usePerfNotices } = await import('./use-perf-notices')
  const { setPresenceGated } = await import('@/attention/agent-auto-ack-presence')
  setPresenceGated(false)
  const { unmount } = renderHook(() => usePerfNotices())
  try {
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(readSignals).toHaveBeenCalledWith({ includeDisk: false })
    expect(show).toHaveBeenCalledWith({ id: 'memory-pressure' }, expect.any(Number))
  } finally {
    unmount()
    setPresenceGated(true)
    focus.mockRestore()
    vi.useRealTimers()
  }
})

it('shows memory when disk was shown a day ago and both are under pressure', async () => {
  vi.useFakeTimers()
  show.mockClear()
  readSignals.mockClear()
  off.splice(0)
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  readSignals.mockResolvedValue({
    disk: { freeBytes: 0, totalBytes: 16 * 1024 ** 3 },
    memory: {
      availableBytes: 0,
      totalBytes: 16 * 1024 ** 3,
      swapTotalBytes: null,
      swapFreeBytes: null
    }
  })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { memory: { readPerfNoticeSignals: readSignals } }
  })
  const { usePerfNotices } = await import('./use-perf-notices')
  const { recordPerfNoticeShown } = await import('./perf-notice-ledger')
  // Disk shown over a day ago is eligible again, but memory has never been shown.
  recordPerfNoticeShown('disk-almost-full', Date.now() - 24 * 60 * 60_000 - 60_000)
  const { setPresenceGated } = await import('@/attention/agent-auto-ack-presence')
  setPresenceGated(false)
  const { unmount } = renderHook(() => usePerfNotices())
  try {
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(readSignals).toHaveBeenCalledWith({ includeDisk: true })
    expect(show).toHaveBeenCalledWith({ id: 'memory-pressure' }, expect.any(Number))
    expect(show).not.toHaveBeenCalledWith(
      { id: 'disk-almost-full', freeBytes: 0 },
      expect.any(Number)
    )
  } finally {
    unmount()
    off.push('disk-almost-full')
    setPresenceGated(true)
    focus.mockRestore()
    vi.useRealTimers()
  }
})
