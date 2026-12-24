// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { WorkerDockSnapshot } from '../../../../../../../shared/orchestration/dock/worker-dock'
import { useWorkerDockColdSeed, useWorkerDockFeed } from './worker-dock-feed'
import { warmWorkerDockFeed } from './warm-worker-dock-feed'

const rpc = vi.hoisted(() => ({
  event: (_value: unknown) => {},
  resolve: (_value: unknown) => {},
  reject: (_error: unknown) => {},
  calls: 0,
  subscribes: 0,
  unsubscribes: 0
}))
const windowPark = vi.hoisted(() => ({
  visible: true,
  listeners: new Set<() => void>()
}))
vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: async (
    _target: unknown,
    _method: unknown,
    _params: unknown,
    observer: { onEvent: (value: unknown) => void }
  ) => {
    rpc.subscribes++
    rpc.event = observer.onEvent
    return {
      unsubscribe: () => {
        rpc.unsubscribes++
      }
    }
  }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: () =>
    new Promise((resolve, reject) => {
      rpc.calls++
      rpc.resolve = resolve
      rpc.reject = reject
    })
}))
vi.mock('@/lib/window-activity/window-park-visibility', () => ({
  getWindowParkVisible: () => windowPark.visible,
  subscribeWindowParkVisibility: (listener: () => void) => {
    windowPark.listeners.add(listener)
    return () => {
      windowPark.listeners.delete(listener)
    }
  }
}))
function setWindowParkVisible(visible: boolean) {
  windowPark.visible = visible
  for (const listener of windowPark.listeners) {
    listener()
  }
}
afterEach(async () => {
  cleanup()
  await Promise.resolve()
  windowPark.visible = true
  windowPark.listeners.clear()
  rpc.subscribes = 0
  rpc.unsubscribes = 0
  vi.useRealTimers()
})

it('filters settled workers from the roster returned by an older host', async () => {
  const presence = { revision: 'feed-legacy:1', open: true }
  const hook = renderHook(() =>
    useWorkerDockFeed({ kind: 'local' }, '33333333-3333-4333-8333-333333333333', true, presence)
  )
  const states = ['running', 'needs-you', 'failed', 'unexpected', 'saving'] as const
  const identities = states.map((state) => ({
    id: state,
    dispatchId: state,
    state,
    changedAt: null,
    ownerActionsAvailable: true,
    settlement: null,
    hasModel: false
  }))
  await act(async () => {
    rpc.event({ revision: 1, expired: false, identities, rows: [], anchor: null })
  })
  expect(hook.result.current.snapshot?.identities.map((row) => row.state)).toEqual([
    'running',
    'needs-you'
  ])
})

it("keeps an older host's recent failures, newest four, and drops the stale ones", async () => {
  const presence = { revision: 'feed-legacy-failures:1', open: true }
  const hook = renderHook(() =>
    useWorkerDockFeed({ kind: 'local' }, '44444444-4444-4444-8444-444444444444', true, presence)
  )
  const now = Date.parse('2026-11-23T12:00:00Z')
  vi.useFakeTimers({ now, toFake: ['Date'] })
  const failure = (id: string, minutesAgo: number) => ({
    id,
    dispatchId: id,
    state: 'failed' as const,
    changedAt: now - minutesAgo * 60_000,
    ownerActionsAvailable: true,
    settlement: `settled:${id}`,
    hasModel: false
  })
  const identities = [
    failure('old', 5 * 60),
    failure('f1', 1),
    failure('f2', 2),
    failure('f3', 3),
    failure('f4', 4),
    failure('f5', 5)
  ]
  await act(async () => {
    rpc.event({ revision: 1, expired: false, identities, rows: [], anchor: null })
  })
  expect(hook.result.current.snapshot?.identities.map((row) => row.id)).toEqual([
    'f1',
    'f2',
    'f3',
    'f4'
  ])
})

it('keeps a newer streamed settlement when an older detail window arrives later', async () => {
  const target = { kind: 'local' } as const
  const presence = { revision: 'feed-test:1', open: true }
  const hook = renderHook(() =>
    useWorkerDockFeed(target, '11111111-1111-4111-8111-111111111111', true, presence)
  )
  const snapshot = (revision: number): WorkerDockSnapshot => ({
    revision,
    expired: false,
    identities: [],
    rows: [],
    anchor: null
  })
  await act(async () => {
    rpc.event(snapshot(2))
  })
  let loading: Promise<void> | undefined
  act(() => {
    loading = hook.result.current.loadWindow?.('old-worker')
  })
  await act(async () => {
    rpc.event(snapshot(3))
  })
  await act(async () => {
    rpc.resolve(snapshot(2))
    await loading
  })
  expect(hook.result.current.snapshot?.revision).toBe(3)
  expect(hook.result.current.available).toBe(true)
})

it('asks the host once for a window already being read, and hands the second caller that read', async () => {
  const target = { kind: 'local' } as const
  const presence = { revision: 'feed-test:2', open: true }
  const hook = renderHook(() =>
    useWorkerDockFeed(target, '33333333-3333-4333-8333-333333333333', true, presence)
  )
  await act(async () => {
    rpc.event({ revision: 1, expired: false, identities: [], rows: [], anchor: null })
  })
  const before = rpc.calls
  let first: Promise<void> | undefined
  let second: Promise<void> | undefined
  act(() => {
    first = hook.result.current.loadWindow?.('tail-worker')
    second = hook.result.current.loadWindow?.('tail-worker')
  })
  expect(rpc.calls).toBe(before + 1)
  expect(second).toBe(first)
  await act(async () => {
    rpc.resolve({ revision: 1, expired: false, identities: [], rows: [], anchor: null })
    await first
  })
})

it('seeds a source again after a failed cold read, and never after one that succeeded', async () => {
  const target = { kind: 'local' } as const
  const session = '22222222-2222-4222-8222-222222222222'
  const mount = () => renderHook(() => useWorkerDockColdSeed(target, session, true))
  rpc.calls = 0
  let hook = mount()
  expect(rpc.calls).toBe(1)
  await act(async () => {
    rpc.reject(new Error('runtime restarting'))
  })
  hook.unmount()
  hook = mount()
  expect(rpc.calls).toBe(2)
  await act(async () => {
    rpc.resolve({})
  })
  hook.unmount()
  mount()
  expect(rpc.calls).toBe(2)
})

it('counts a feed loss that recovers before React renders, read live', async () => {
  const presence = { revision: 'feed-losses:1', open: true }
  const hook = renderHook(() =>
    useWorkerDockFeed({ kind: 'local' }, '55555555-5555-4555-8555-555555555555', true, presence)
  )
  const snapshot = { revision: 1, expired: false, identities: [], rows: [], anchor: null }
  await act(async () => {
    rpc.event(snapshot)
  })
  const { readLosses } = hook.result.current
  expect(readLosses()).toBe(0)
  // A loss and its recovery published back to back, with no render between them.
  rpc.event({ ...snapshot, revision: 2, unavailable: true })
  rpc.event({ ...snapshot, revision: 3 })
  expect(readLosses()).toBe(1)
  await act(async () => {})
  expect(hook.result.current.available).toBe(true)
  expect(hook.result.current.readLosses()).toBe(1)
})

it('releases a warm feed subscription when the window parks and reacquires on show', async () => {
  const target = { kind: 'local' } as const
  const sessionId = '66666666-6666-4666-8666-666666666666'
  const presence = { revision: 'feed-park:1', open: true }

  const warm = warmWorkerDockFeed(target, sessionId, presence)
  const hook = renderHook(() => useWorkerDockFeed(target, sessionId, true, presence, false))
  let answeredSettled = false
  void warm.answered?.then(() => {
    answeredSettled = true
  })
  await Promise.resolve()
  expect(rpc.subscribes).toBe(1)
  expect(rpc.unsubscribes).toBe(0)

  // Parking the window releases both the hook and warm listeners, tearing down the RPC subscription.
  await act(async () => {
    setWindowParkVisible(false)
  })
  await Promise.resolve()
  expect(rpc.unsubscribes).toBe(1)
  expect(answeredSettled).toBe(true)

  // With only the warm holder remaining and no revision change, showing reacquires and hiding releases again.
  hook.unmount()
  await Promise.resolve()
  setWindowParkVisible(true)
  await Promise.resolve()
  expect(rpc.subscribes).toBe(2)
  expect(rpc.unsubscribes).toBe(1)

  setWindowParkVisible(false)
  await Promise.resolve()
  expect(rpc.unsubscribes).toBe(2)

  // Releasing while parked removes the visibility watcher so later shows do not resubscribe.
  warm.release()
  expect(windowPark.listeners.size).toBe(0)
  setWindowParkVisible(true)
  await Promise.resolve()
  expect(rpc.subscribes).toBe(2)

  // Starting warm while already parked defers subscription until the window shows.
  setWindowParkVisible(false)
  const hiddenWarm = warmWorkerDockFeed(target, '77777777-7777-4777-8777-777777777777', {
    revision: 'feed-park-hidden:1',
    open: true
  })
  expect(hiddenWarm.answered).toBeNull()
  expect(rpc.subscribes).toBe(2)
  setWindowParkVisible(true)
  await Promise.resolve()
  expect(rpc.subscribes).toBe(3)
  hiddenWarm.release()
  await Promise.resolve()
  expect(rpc.unsubscribes).toBe(3)
  expect(windowPark.listeners.size).toBe(0)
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
