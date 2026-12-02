// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useTaskPagePreflightRetry } from './use-task-page-preflight-retry'

it('retries a missing CLI only while Tasks is visible and no check is pending', () => {
  vi.useFakeTimers()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  let checks = 0
  const refresh = async (): Promise<void> => {
    checks += 1
  }
  const advance = (ms: number): void => {
    act(() => {
      vi.advanceTimersByTime(ms)
    })
  }
  const setVisibility = (state: DocumentVisibilityState): void => {
    visibility.mockReturnValue(state)
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
  }
  const { rerender, unmount } = renderHook(
    ({ installed, loading }) => useTaskPagePreflightRetry(!installed && !loading, refresh),
    { initialProps: { installed: false, loading: false } }
  )
  try {
    advance(29_999)
    expect(checks).toBe(0)
    setVisibility('hidden')
    advance(60_000)
    expect(checks).toBe(0)

    setVisibility('visible')
    advance(30_000)
    expect(checks).toBe(1)
    rerender({ installed: false, loading: true })
    advance(60_000)
    expect(checks).toBe(1)

    rerender({ installed: false, loading: false })
    advance(30_000)
    expect(checks).toBe(2)
    rerender({ installed: true, loading: false })
    advance(60_000)
    expect(checks).toBe(2)

    rerender({ installed: false, loading: false })
    unmount()
    advance(60_000)
    expect(checks).toBe(2)
  } finally {
    visibility.mockRestore()
    vi.useRealTimers()
  }
})
