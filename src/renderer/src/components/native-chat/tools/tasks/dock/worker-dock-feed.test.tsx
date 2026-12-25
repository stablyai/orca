// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useWorkerDockFeed } from './worker-dock-feed'

const rpc = vi.hoisted(() => ({
  event: (_value: unknown) => {}
}))
vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: async (
    _target: unknown,
    _method: unknown,
    _params: unknown,
    observer: { onEvent: (value: unknown) => void }
  ) => {
    rpc.event = observer.onEvent
    return { unsubscribe: () => {} }
  }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: () => new Promise(() => {})
}))
vi.mock('@/lib/window-activity/window-park-visibility', () => ({
  getWindowParkVisible: () => true,
  subscribeWindowParkVisibility: () => () => {}
}))

afterEach(async () => {
  cleanup()
  await Promise.resolve()
  vi.useRealTimers()
})

it('computes paired-host clock offset from snapshot.hostNow and keeps local or legacy hosts at 0', async () => {
  const clientNow = Date.parse('2026-12-24T11:55:10.300Z')
  vi.useFakeTimers({ now: clientNow, toFake: ['Date'] })
  const remoteTarget = { kind: 'environment', environmentId: 'srv-clock-skew' } as const
  const presence = { revision: 'feed-clock:1', open: true }

  const remote = renderHook(() =>
    useWorkerDockFeed(remoteTarget, '88888888-8888-4888-8888-888888888888', true, presence)
  )
  // Older host omits hostNow -> offset remains 0.
  await act(async () => {
    rpc.event({
      revision: 1,
      currentOnly: true,
      expired: false,
      identities: [],
      rows: [],
      anchor: null
    })
  })
  expect(remote.result.current.hostClockOffsetMs).toBe(0)

  // Paired host clock is 2 minutes behind client (+120_000 ms offset) with 300ms network jitter.
  await act(async () => {
    rpc.event({
      revision: 2,
      hostNow: clientNow - 120_300,
      currentOnly: true,
      expired: false,
      identities: [],
      rows: [],
      anchor: null
    })
  })
  expect(remote.result.current.hostClockOffsetMs).toBe(120_000)

  // Paired host clock is 90 seconds ahead of client (-90_000 ms offset).
  await act(async () => {
    rpc.event({
      revision: 3,
      hostNow: clientNow + 89_800,
      currentOnly: true,
      expired: false,
      identities: [],
      rows: [],
      anchor: null
    })
  })
  expect(remote.result.current.hostClockOffsetMs).toBe(-90_000)

  // Local target always reports 0 offset even if hostNow differs slightly.
  const local = renderHook(() =>
    useWorkerDockFeed({ kind: 'local' }, '99999999-9999-4999-8999-999999999999', true, presence)
  )
  await act(async () => {
    rpc.event({
      revision: 1,
      hostNow: clientNow - 120_000,
      currentOnly: true,
      expired: false,
      identities: [],
      rows: [],
      anchor: null
    })
  })
  expect(local.result.current.hostClockOffsetMs).toBe(0)
})
