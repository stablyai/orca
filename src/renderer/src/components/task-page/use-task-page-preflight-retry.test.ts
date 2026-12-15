// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { TaskSourceHostAvailability } from './source-selection/task-source-context-summary'
import { useTaskPagePreflightRetry } from './use-task-page-preflight-retry'

it('retries the unavailable hosts without overlapping or running while hidden', async () => {
  vi.useFakeTimers()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const remoteProbe = Promise.withResolvers<void>()
  const checks: string[] = []
  const refreshDesktop = async (): Promise<void> => {
    checks.push('desktop')
  }
  const refreshRuntime = async (hostId: TaskSourceHostAvailability['hostId']): Promise<void> => {
    checks.push(hostId)
    await remoteProbe.promise
  }
  const advance = async (ms: number): Promise<void> => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }
  const setVisibility = (state: DocumentVisibilityState): void => {
    visibility.mockReturnValue(state)
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
  }
  const unavailable: TaskSourceHostAvailability[] = [
    { hostId: 'runtime:server', reason: 'unavailable-source-tool' },
    { hostId: 'runtime:server', reason: 'unavailable-source-tool' },
    { hostId: 'runtime:offline', reason: 'unavailable-source-tool' },
    { hostId: 'local', reason: 'missing-provider-auth' }
  ]
  const { rerender, unmount } = renderHook(
    ({ availability }) =>
      useTaskPagePreflightRetry(
        availability,
        ['runtime:server'],
        false,
        refreshDesktop,
        refreshRuntime
      ),
    { initialProps: { availability: unavailable } }
  )
  try {
    await advance(29_999)
    expect(checks).toEqual([])
    setVisibility('hidden')
    await advance(60_000)
    expect(checks).toEqual([])

    setVisibility('visible')
    await advance(0)
    expect(checks).toEqual(['runtime:server'])
    await advance(60_000)
    expect(checks).toEqual(['runtime:server'])

    remoteProbe.resolve()
    await advance(29_999)
    expect(checks).toEqual(['runtime:server'])
    await advance(1)
    expect(checks).toEqual(['runtime:server', 'runtime:server'])

    rerender({ availability: [{ hostId: 'local', reason: 'unavailable-source-tool' }] })
    await advance(30_000)
    expect(checks).toEqual(['runtime:server', 'runtime:server', 'desktop'])
    rerender({ availability: [] })
    await advance(60_000)
    expect(checks).toEqual(['runtime:server', 'runtime:server', 'desktop'])

    rerender({ availability: unavailable })
    unmount()
    await advance(60_000)
    expect(checks).toEqual(['runtime:server', 'runtime:server', 'desktop'])
  } finally {
    visibility.mockRestore()
    vi.useRealTimers()
  }
})
