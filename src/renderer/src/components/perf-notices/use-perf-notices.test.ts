// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { OldOrcaChatsPreview } from '../../../../shared/workspace-cleanup/old-orca-chats'

const { show, call } = vi.hoisted(() => ({ show: vi.fn(), call: vi.fn() }))
vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      activeModal: 'none',
      settings: {
        orcaChatHistoryNoticeEligible: true,
        perfNoticesOff: ['disk-almost-full', 'memory-pressure']
      }
    })
  }
}))
vi.mock('@/app-shell/chrome/desktop-window-chrome', () => ({
  isPairedWebClientWindow: () => false
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: call }))
vi.mock('./perf-notice-toast', () => ({ showPerfNotice: show }))

it('delivers the completed measurement after focus returns without measuring again', async () => {
  vi.useFakeTimers()
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const preview = Promise.withResolvers<OldOrcaChatsPreview>()
  call.mockImplementation((_target, method) =>
    method === 'workspaceCleanup.orcaChatHistoryDiskUsage'
      ? Promise.resolve({ bytes: 8_000_000_000 })
      : preview.promise
  )
  const { usePerfNotices } = await import('./use-perf-notices')
  const { setPresenceGated } = await import('@/attention/agent-auto-ack-presence')
  setPresenceGated(false)
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  const { unmount } = renderHook(() => usePerfNotices())
  try {
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(call).toHaveBeenCalledTimes(2)
    focus.mockReturnValue(false)
    window.dispatchEvent(new Event('blur'))
    const measured = {
      previewId: 'preview',
      bytes: 6_000_000_000,
      chats: 40,
      expiresAt: Date.now() + 600_000
    }
    preview.resolve(measured)
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(show).not.toHaveBeenCalled()

    focus.mockReturnValue(true)
    window.dispatchEvent(new Event('focus'))
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(show).toHaveBeenCalledWith({ id: 'orca-chat-history', ...measured }, expect.any(Number))
    expect(call).toHaveBeenCalledTimes(2)
  } finally {
    unmount()
    setPresenceGated(true)
    focus.mockRestore()
    vi.useRealTimers()
  }
})

it('re-measures when a retained preview expires before focus returns', async () => {
  vi.useFakeTimers()
  show.mockClear()
  call.mockReset()
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const first = Promise.withResolvers<OldOrcaChatsPreview>()
  const second = {
    previewId: 'preview-2',
    bytes: 6_000_000_000,
    chats: 40,
    expiresAt: Date.now() + 2 * 3_600_000
  }
  let measures = 0
  call.mockImplementation((_target, method) => {
    if (method === 'workspaceCleanup.orcaChatHistoryDiskUsage') {
      return Promise.resolve({ bytes: 8_000_000_000 })
    }
    measures += 1
    return measures === 1 ? first.promise : Promise.resolve(second)
  })
  const { usePerfNotices } = await import('./use-perf-notices')
  const { setPresenceGated } = await import('@/attention/agent-auto-ack-presence')
  setPresenceGated(false)
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  const { unmount } = renderHook(() => usePerfNotices())
  try {
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    focus.mockReturnValue(false)
    window.dispatchEvent(new Event('blur'))
    first.resolve({
      previewId: 'preview-1',
      bytes: 6_000_000_000,
      chats: 40,
      expiresAt: Date.now() + 600_000
    })
    await act(() => vi.advanceTimersByTimeAsync(11 * 60_000))
    expect(show).not.toHaveBeenCalled()

    focus.mockReturnValue(true)
    window.dispatchEvent(new Event('focus'))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(show).toHaveBeenCalledWith({ id: 'orca-chat-history', ...second }, expect.any(Number))
    expect(measures).toBe(2)
  } finally {
    unmount()
    setPresenceGated(true)
    focus.mockRestore()
    vi.useRealTimers()
  }
})
