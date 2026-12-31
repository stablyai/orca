import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerDockSnapshot } from '#shared/orchestration/dock/worker-dock'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeRpcSubscriptionHandlers } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { getOrCreateWorkerDockFeed } from './worker-dock-feed'

const { subscribeRuntimeRpcMock, callRuntimeRpcMock } = vi.hoisted(() => ({
  subscribeRuntimeRpcMock:
    vi.fn<
      (
        target: RuntimeClientTarget,
        method: string,
        params: unknown,
        handlers: RuntimeRpcSubscriptionHandlers
      ) => Promise<{ unsubscribe: () => void }>
    >(),
  callRuntimeRpcMock: vi.fn<(...args: unknown[]) => Promise<unknown>>()
}))

vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: (...args: Parameters<typeof subscribeRuntimeRpcMock>) =>
    subscribeRuntimeRpcMock(...args)
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

const PAIRED_TARGET: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-paired-1' }

function makeSnapshot(
  revision: number,
  workerIds: readonly string[],
  overrides: Partial<WorkerDockSnapshot> = {}
): WorkerDockSnapshot {
  const identities = workerIds.map((id) => ({
    id,
    dispatchId: `dispatch-${id}`,
    state: 'running' as const,
    changedAt: 1_700_000_000_000,
    ownerActionsAvailable: true,
    settlement: null,
    hasModel: false
  }))
  const rows = workerIds.map((id) => ({
    kind: 'worker' as const,
    id,
    dispatchId: `dispatch-${id}`,
    source: 'orca_session_id:test',
    name: `Worker ${id}`,
    title: `Task ${id}`,
    model: null,
    state: 'running' as const,
    changedAt: 1_700_000_000_000,
    startedAt: 1_700_000_000_000,
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: true,
    ownerActionsAvailable: true
  }))
  return {
    revision,
    currentOnly: true,
    expired: false,
    identities,
    rows,
    anchor: null,
    ...overrides
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

describe('WorkerDockFeed paired slow-startup resilience', () => {
  const cleanups: (() => void)[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    subscribeRuntimeRpcMock.mockReset()
    callRuntimeRpcMock.mockReset()
  })

  afterEach(async () => {
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
    await flushMicrotasks()
    vi.useRealTimers()
  })

  it('keeps the first paired startup timeout quiet while retrying, then transitions cleanly to 3 running workers', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111101'
    let retryHandlers: RuntimeRpcSubscriptionHandlers | undefined
    subscribeRuntimeRpcMock
      .mockRejectedValueOnce(
        new Error(
          "Error invoking remote method 'runtimeEnvironments:subscribe': Error: Timed out waiting for the remote Orca runtime subscription to start."
        )
      )
      .mockImplementationOnce(async (_target, _method, _params, handlers) => {
        retryHandlers = handlers
        return { unsubscribe: vi.fn() }
      })

    const feed = getOrCreateWorkerDockFeed(PAIRED_TARGET, sessionId, {
      revision: 'epoch-a:1',
      open: true
    })!
    cleanups.push(feed.subscribe(() => {}, true))
    await flushMicrotasks()

    expect(feed.read()).toMatchObject({
      snapshot: null,
      available: false,
      retryingInitialStartup: true,
      losses: 1
    })

    await vi.advanceTimersByTimeAsync(5_000)
    expect(subscribeRuntimeRpcMock).toHaveBeenCalledTimes(2)
    expect(feed.read().retryingInitialStartup).toBe(true)

    retryHandlers?.onEvent(makeSnapshot(1, ['w1', 'w2', 'w3']))
    expect(feed.read()).toMatchObject({
      available: true,
      retryingInitialStartup: false,
      losses: 1
    })
    expect(feed.read().snapshot?.identities.map((row) => row.id)).toEqual(['w1', 'w2', 'w3'])
    expect(feed.read().rows.size).toBe(3)
  })

  it('shows failure on a second consecutive startup loss and never alternates quiet and error', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111102'
    let thirdHandlers: RuntimeRpcSubscriptionHandlers | undefined
    subscribeRuntimeRpcMock
      .mockRejectedValueOnce({ code: 'runtime_timeout', message: 'Timed out' })
      .mockRejectedValueOnce({ code: 'runtime_timeout', message: 'Timed out again' })
      .mockImplementationOnce(async (_target, _method, _params, handlers) => {
        thirdHandlers = handlers
        return { unsubscribe: vi.fn() }
      })

    const feed = getOrCreateWorkerDockFeed(PAIRED_TARGET, sessionId, {
      revision: 'epoch-b:1',
      open: true
    })!
    cleanups.push(feed.subscribe(() => {}, true))
    await flushMicrotasks()

    expect(feed.read()).toMatchObject({
      snapshot: null,
      available: false,
      retryingInitialStartup: true,
      losses: 1
    })

    await vi.advanceTimersByTimeAsync(5_000)
    expect(feed.read()).toMatchObject({
      snapshot: null,
      available: false,
      retryingInitialStartup: false,
      losses: 2
    })

    await vi.advanceTimersByTimeAsync(5_000)
    thirdHandlers?.onClose()
    expect(feed.read()).toMatchObject({
      snapshot: null,
      available: false,
      retryingInitialStartup: false,
      losses: 3
    })
  })

  it('shows hard errors immediately without quiet retry', async () => {
    const cases: {
      id: string
      setup: (handlers: RuntimeRpcSubscriptionHandlers) => Promise<{ unsubscribe: () => void }>
      expectRetry: boolean
    }[] = [
      {
        id: '11111111-1111-4111-8111-111111111103',
        setup: async (handlers) => {
          handlers.onError({ code: 'forbidden', message: 'Denied' })
          return { unsubscribe: vi.fn() }
        },
        expectRetry: false
      },
      {
        id: '11111111-1111-4111-8111-111111111104',
        setup: async () => {
          throw new Error("Error invoking remote method 'runtimeEnvironments:subscribe': forbidden")
        },
        expectRetry: false
      },
      {
        id: '11111111-1111-4111-8111-111111111105',
        setup: async () => {
          throw Object.assign(new Error('Unsupported'), { code: 'unsupported' })
        },
        expectRetry: false
      },
      {
        id: '11111111-1111-4111-8111-111111111106',
        setup: async (handlers) => {
          handlers.onError({ code: 'unsupported_method', message: 'Unsupported method' })
          return { unsubscribe: vi.fn() }
        },
        expectRetry: false
      },
      {
        id: '11111111-1111-4111-8111-111111111107',
        setup: async (handlers) => {
          handlers.onEvent({ bad: true })
          return { unsubscribe: vi.fn() }
        },
        expectRetry: true
      },
      {
        id: '11111111-1111-4111-8111-111111111108',
        setup: async (handlers) => {
          handlers.onEvent(makeSnapshot(1, [], { unavailable: true }))
          return { unsubscribe: vi.fn() }
        },
        expectRetry: false
      }
    ]

    for (const testCase of cases) {
      subscribeRuntimeRpcMock.mockReset()
      subscribeRuntimeRpcMock.mockImplementationOnce((_target, _method, _params, handlers) =>
        testCase.setup(handlers)
      )
      subscribeRuntimeRpcMock.mockResolvedValue({ unsubscribe: vi.fn() })

      const feed = getOrCreateWorkerDockFeed(PAIRED_TARGET, testCase.id, {
        revision: 'epoch-hard:1',
        open: true
      })!
      const unsub = feed.subscribe(() => {}, true)
      cleanups.push(unsub)
      await flushMicrotasks()

      expect(feed.read().available).toBe(false)
      expect(feed.read().retryingInitialStartup).toBe(false)
      expect(feed.read().losses).toBe(1)

      await vi.advanceTimersByTimeAsync(5_000)
      expect(subscribeRuntimeRpcMock).toHaveBeenCalledTimes(testCase.expectRetry ? 2 : 1)
    }
  })

  it('clears quiet startup retry when the retry receives an explicit host unavailable snapshot', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111109'
    let retryHandlers: RuntimeRpcSubscriptionHandlers | undefined
    subscribeRuntimeRpcMock
      .mockRejectedValueOnce({ code: 'runtime_timeout', message: 'Timed out' })
      .mockImplementationOnce(async (_target, _method, _params, handlers) => {
        retryHandlers = handlers
        return { unsubscribe: vi.fn() }
      })

    const feed = getOrCreateWorkerDockFeed(PAIRED_TARGET, sessionId, {
      revision: 'epoch-unavail:1',
      open: true
    })!
    cleanups.push(feed.subscribe(() => {}, true))
    await flushMicrotasks()

    expect(feed.read().retryingInitialStartup).toBe(true)

    await vi.advanceTimersByTimeAsync(5_000)
    retryHandlers?.onEvent(makeSnapshot(1, [], { unavailable: true }))
    expect(feed.read()).toMatchObject({
      available: false,
      retryingInitialStartup: false,
      losses: 2
    })
  })

  it('retains the prior snapshot across same-session revision prefix replacement without faking actions or blocking lower revisions', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111110'
    let handlers1: RuntimeRpcSubscriptionHandlers | undefined
    let handlers2: RuntimeRpcSubscriptionHandlers | undefined
    subscribeRuntimeRpcMock
      .mockImplementationOnce(async (_target, _method, _params, handlers) => {
        handlers1 = handlers
        return { unsubscribe: vi.fn() }
      })
      .mockRejectedValueOnce({ code: 'runtime_timeout', message: 'Slow reconnect' })
      .mockImplementationOnce(async (_target, _method, _params, handlers) => {
        handlers2 = handlers
        return { unsubscribe: vi.fn() }
      })

    const feed1 = getOrCreateWorkerDockFeed(PAIRED_TARGET, sessionId, {
      revision: 'epoch-1:5',
      open: true
    })!
    const unsub1 = feed1.subscribe(() => {}, true)
    cleanups.push(unsub1)
    await flushMicrotasks()

    handlers1?.onEvent(makeSnapshot(5, ['w1']))
    expect(feed1.read().snapshot?.identities).toHaveLength(1)

    const feed2 = getOrCreateWorkerDockFeed(PAIRED_TARGET, sessionId, {
      revision: 'epoch-2:1',
      open: true
    })!
    expect(feed2).not.toBe(feed1)
    expect(feed2.read()).toMatchObject({
      available: true,
      retryingInitialStartup: false,
      losses: 0
    })
    expect(feed2.read().rows.size).toBe(0)
    expect(feed2.read().snapshot?.identities).toEqual([
      expect.objectContaining({
        id: 'w1',
        state: 'running',
        ownerActionsAvailable: false
      })
    ])

    unsub1()
    cleanups.push(feed2.subscribe(() => {}, true))
    await flushMicrotasks()

    // Even if the new revision's first connect times out, the retained worker keeps it out of an empty error state.
    expect(feed2.read().available).toBe(false)
    expect(feed2.read().losses).toBe(1)
    expect(feed2.read().snapshot?.identities).toHaveLength(1)

    // The new epoch's first snapshot has revision 1 (< prior epoch's 5) and must still replace the seed.
    await vi.advanceTimersByTimeAsync(5_000)
    handlers2?.onEvent(makeSnapshot(1, ['w1', 'w2', 'w3']))
    expect(feed2.read()).toMatchObject({
      available: true,
      retryingInitialStartup: false,
      losses: 1
    })
    expect(feed2.read().snapshot?.revision).toBe(1)
    expect(feed2.read().snapshot?.identities.map((row) => row.id)).toEqual(['w1', 'w2', 'w3'])
    expect(feed2.read().snapshot?.identities[0]?.ownerActionsAvailable).toBe(true)
    expect(feed2.read().rows.size).toBe(3)
  })

  it('ignores a late stale-generation rejection after recovery and clears quiet retry on final unsubscribe', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111111'
    let rejectFirstSetup: ((error: unknown) => void) | undefined
    let firstHandlers: RuntimeRpcSubscriptionHandlers | undefined
    let secondHandlers: RuntimeRpcSubscriptionHandlers | undefined
    subscribeRuntimeRpcMock
      .mockImplementationOnce(
        (_target, _method, _params, handlers) =>
          new Promise<{ unsubscribe: () => void }>((_resolve, reject) => {
            firstHandlers = handlers
            rejectFirstSetup = reject
          })
      )
      .mockImplementationOnce(async (_target, _method, _params, handlers) => {
        secondHandlers = handlers
        return { unsubscribe: vi.fn() }
      })

    const feed = getOrCreateWorkerDockFeed(PAIRED_TARGET, sessionId, {
      revision: 'epoch-stale:1',
      open: true
    })!
    const unsub = feed.subscribe(() => {}, true)
    cleanups.push(unsub)

    firstHandlers?.onClose()
    expect(feed.read().retryingInitialStartup).toBe(true)

    await vi.advanceTimersByTimeAsync(5_000)
    secondHandlers?.onEvent(makeSnapshot(1, ['w1', 'w2', 'w3']))
    expect(feed.read()).toMatchObject({
      available: true,
      retryingInitialStartup: false,
      losses: 1
    })

    // Late rejection from generation 1 must be ignored after generation 2 recovered.
    rejectFirstSetup?.({ code: 'runtime_timeout', message: 'Late rejection' })
    await flushMicrotasks()
    expect(feed.read()).toMatchObject({
      available: true,
      retryingInitialStartup: false,
      losses: 1
    })
    expect(feed.read().snapshot?.identities).toHaveLength(3)

    // Final unsubscribe on a fresh feed cancels the pending retry and clears retryingInitialStartup.
    subscribeRuntimeRpcMock.mockReset()
    subscribeRuntimeRpcMock.mockRejectedValueOnce({ code: 'runtime_timeout', message: 'Timed out' })
    const feedB = getOrCreateWorkerDockFeed(PAIRED_TARGET, '11111111-1111-4111-8111-111111111112', {
      revision: 'epoch-unsub:1',
      open: true
    })!
    const unsubB = feedB.subscribe(() => {}, true)
    await flushMicrotasks()
    expect(feedB.read().retryingInitialStartup).toBe(true)

    unsubB()
    await flushMicrotasks()
    expect(feedB.read().retryingInitialStartup).toBe(false)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(subscribeRuntimeRpcMock).toHaveBeenCalledTimes(1)
  })
})
