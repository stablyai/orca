// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

const { show, readSignals } = vi.hoisted(() => ({ show: vi.fn(), readSignals: vi.fn() }))
vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      activeModal: 'none',
      settings: { perfNoticesOff: ['disk-almost-full'] }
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
