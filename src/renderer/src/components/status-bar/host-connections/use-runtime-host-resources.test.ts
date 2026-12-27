// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useRuntimeHostResources } from './use-runtime-host-resources'

const callRuntimeRpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))

beforeEach(() => {
  vi.useFakeTimers()
  callRuntimeRpc.mockReset()
  callRuntimeRpc.mockRejectedValue(new Error('offline'))
})
afterEach(() => {
  vi.useRealTimers()
})

it('keeps an idle host up for a person opening or refreshing, not for the open panel', async () => {
  const lastRead = () => callRuntimeRpc.mock.lastCall?.[3]
  const { result, unmount } = renderHook(() => useRuntimeHostResources(true, 'server-1', 1000))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(lastRead()).toMatchObject({ background: false })

  await act(() => vi.advanceTimersByTimeAsync(1000))
  expect(lastRead()).toMatchObject({ background: true })

  await act(async () => result.current.refresh())
  expect(lastRead()).toMatchObject({ background: false })
  unmount()
})
