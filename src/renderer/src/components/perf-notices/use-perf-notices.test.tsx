// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { setPresenceGated } from '@/attention/agent-auto-ack-presence'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import { CODEX_HISTORY_NOTICE_BYTES } from '../../../../shared/workspace-cleanup/codex-history-disk-usage'
import { showPerfNotice } from './perf-notice-toast'
import { usePerfNotices } from './use-perf-notices'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('./perf-notice-toast', () => ({ showPerfNotice: vi.fn() }))

afterEach(() => {
  cleanup()
  setPresenceGated(true)
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('stops after three failed history reads and shows the notice after refocus and recovery', async () => {
  const minute = 60_000
  vi.useFakeTimers({ now: Date.now() + 15 * minute })
  setPresenceGated(false)
  const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.stubGlobal('api', {
    memory: { readPerfNoticeSignals: async () => null },
    ui: { set: async () => {} }
  })
  useAppStore.setState({ codexHistoryCleanupNoticeSeen: false })
  const read = vi.mocked(callRuntimeRpc)
  read.mockRejectedValueOnce(new Error('worker exited'))
  read.mockRejectedValueOnce(new Error('worker unavailable'))
  read.mockRejectedValueOnce(new Error('worker timed out'))
  read.mockResolvedValue({
    bytes: CODEX_HISTORY_NOTICE_BYTES,
    freeableBytes: CODEX_HISTORY_NOTICE_BYTES,
    rollouts: 1,
    complete: true
  })

  renderHook(() => usePerfNotices())
  await vi.advanceTimersByTimeAsync(30 * minute)
  expect(read).toHaveBeenCalledTimes(3)
  expect(useAppStore.getState().codexHistoryCleanupNoticeSeen).toBe(false)

  hasFocus.mockReturnValue(false)
  window.dispatchEvent(new Event('blur'))
  hasFocus.mockReturnValue(true)
  window.dispatchEvent(new Event('focus'))
  await vi.advanceTimersByTimeAsync(10 * minute)

  expect(read).toHaveBeenCalledTimes(4)
  expect(useAppStore.getState().codexHistoryCleanupNoticeSeen).toBe(true)
  expect(showPerfNotice).toHaveBeenCalledExactlyOnceWith(
    { id: 'codex-history', freeableBytes: CODEX_HISTORY_NOTICE_BYTES, complete: true },
    expect.any(Number)
  )
})
