// Perf contract: opening a chat never waits on external history, and refreshes stay bounded,
// coalesced and fully cancelled on close, hide, or host stop (#703, #37263, #43833, #69397).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  buildAtRestAuthorityCheck,
  refreshOpenStructuredAgentSessionAtRestHistory
} from './structured-agent-session-at-rest-history-refresh'
import { createStructuredAgentSessionAtRestHistoryScheduler } from './structured-agent-session-at-rest-history-scheduler'
import { createStructuredAgentSessionConversationReads } from './structured-agent-session-conversation-reads'
import { recordingStructuredAgentSessionLogger } from './testing/structured-agent-session-logger.test-fixture'

const SETTLE_MS = 350
const COOLDOWN_MS = 3_000

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

function harness(run: (id: string, signal: AbortSignal) => Promise<void>) {
  const { logger, entries } = recordingStructuredAgentSessionLogger()
  const closers = new Map<string, () => void>()
  const scheduler = createStructuredAgentSessionAtRestHistoryScheduler({
    run,
    logger: () => logger,
    watchClose: (id, closed) => {
      closers.set(id, closed)
      return () => closers.delete(id)
    }
  })
  return { scheduler, entries, close: (id: string) => closers.get(id)?.(), closers }
}

it('reveal and subscribe return the saved journal while the provider transcript read hangs', async () => {
  const hung = vi.fn((_input: unknown) => new Promise<void>(() => {}))
  const forget = vi.fn()
  const record = {
    sessionId: 'chat-a',
    provider: 'antigravity',
    location: { workspaceId: 'ws' },
    ownerObservation: {
      unreconciled: false,
      claimStatus: 'released',
      ownerProcess: null,
      reservedSpawnToken: null,
      handoffStage: null,
      handoffOperationId: null
    },
    providerHandleChain: []
  }
  const session = { journal: { name: 'saved' } }
  const observers: ((hint: { kind: string }) => void)[] = []
  const sessions = Object.assign(new Map([['chat-a', session]]), {
    observeConversationPublications: (_id: string, o: { next: (h: { kind: string }) => void }) => {
      observers.push(o.next)
      return () => {}
    }
  })
  const serialize = vi.fn()
  const { logger } = recordingStructuredAgentSessionLogger()
  const context = {
    deps: {
      store: { getConversation: () => record },
      logger,
      agents: {
        registration: () => ({
          adapter: { reconcileAtRestHistory: hung, forgetAtRestHistory: forget }
        })
      }
    },
    sessions,
    serialize,
    runtimeState: { startFlights: { has: () => false } },
    conversation: async () => session
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reveal and subscribe read only these fields.
  const reads = createStructuredAgentSessionConversationReads(() => context as never)
  const unsubscribe = vi.fn()

  await expect(reads.revealSession('chat-a')).resolves.toMatchObject({ readable: true })
  const closeSubscription = await reads.subscribe(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: subscribe forwards the input unchanged.
    { sessionId: 'chat-a' } as never,
    { subscribe: async () => unsubscribe }
  )
  expect(hung).not.toHaveBeenCalled()
  expect(serialize).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  expect(hung).toHaveBeenCalledTimes(1)
  expect(serialize).not.toHaveBeenCalled()

  // Closing the chat drops the provider's cached stamp.
  observers.forEach((next) => next({ kind: 'detach' }))
  expect(forget).toHaveBeenCalledWith('chat-a')
  closeSubscription()
  expect(unsubscribe).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('coalesces requests, honours cooldown, and runs one trailing refresh after a flight', async () => {
  let gate = deferred()
  const run = vi.fn(() => gate.promise)
  const { scheduler } = harness(run)

  for (let i = 0; i < 5; i++) {
    scheduler.request('a')
  }
  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  expect(run).toHaveBeenCalledTimes(1)

  scheduler.request('a')
  scheduler.request('a')
  gate.resolve()
  gate = deferred()
  await vi.advanceTimersByTimeAsync(COOLDOWN_MS - 1)
  expect(run).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(run).toHaveBeenCalledTimes(2)
  gate.resolve()
  await vi.advanceTimersByTimeAsync(0)

  // Within cooldown: no source work until it ends; steady idle holds no timers.
  scheduler.request('a')
  await vi.advanceTimersByTimeAsync(COOLDOWN_MS - 1)
  expect(run).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(run).toHaveBeenCalledTimes(3)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(run).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
})

it('bounds concurrent refreshes at four and isolates failures', async () => {
  let active = 0
  let peak = 0
  const gates: (() => void)[] = []
  const run = vi.fn(async (id: string) => {
    active++
    peak = Math.max(peak, active)
    await new Promise<void>((resolve) => gates.push(resolve))
    active--
    if (id === 'chat-0') {
      throw new Error('transcript unreadable')
    }
  })
  const { scheduler, entries } = harness(run)
  for (let i = 0; i < 10; i++) {
    scheduler.request(`chat-${i}`)
  }
  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  expect(run).toHaveBeenCalledTimes(4)
  while (gates.length > 0) {
    gates.shift()!()
    await vi.advanceTimersByTimeAsync(0)
  }
  expect(run).toHaveBeenCalledTimes(10)
  expect(peak).toBe(4)
  expect(entries.filter((e) => e.message.includes('history failed'))).toHaveLength(1)

  // A later user event retries the failed chat.
  await vi.advanceTimersByTimeAsync(COOLDOWN_MS)
  scheduler.request('chat-0')
  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  expect(run).toHaveBeenCalledTimes(11)
})

it('closing a chat or stopping the host cancels its timer, aborts its flight and unwatches', async () => {
  const signals: AbortSignal[] = []
  const run = vi.fn((_id: string, signal: AbortSignal) => {
    signals.push(signal)
    return new Promise<void>(() => {})
  })
  const { scheduler, entries, close, closers } = harness(run)

  scheduler.request('flying')
  scheduler.request('pending')
  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  scheduler.request('pending-2')
  close('pending-2')
  expect(run.mock.calls.map(([id]) => id)).toEqual(['flying', 'pending'])

  scheduler.request('flying')
  close('flying')
  close('pending')
  expect(signals.every((signal) => signal.aborted)).toBe(true)
  expect(closers.size).toBe(0)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(run).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
  expect(entries).toHaveLength(0)
})

it('a closed chat frees its permit even while its provider read still hangs', async () => {
  const run = vi.fn((_id: string, _signal: AbortSignal) => new Promise<void>(() => {}))
  const { scheduler, close } = harness(run)
  for (let i = 0; i < 5; i++) {
    scheduler.request(`chat-${i}`)
  }
  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  expect(run).toHaveBeenCalledTimes(4)

  close('chat-0')
  await vi.advanceTimersByTimeAsync(0)
  expect(run.mock.calls.map(([id]) => id)).toEqual([
    'chat-0',
    'chat-1',
    'chat-2',
    'chat-3',
    'chat-4'
  ])
})

it('cancelPending cancels a queued permit waiter without blocking later refreshes', async () => {
  const gates = new Map<string, () => void>()
  const run = vi.fn(
    (id: string) =>
      new Promise<void>((resolve) => {
        gates.set(id, resolve)
      })
  )
  const { scheduler } = harness(run)
  for (let i = 0; i < 5; i++) {
    scheduler.request(`chat-${i}`)
  }
  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  expect(run).toHaveBeenCalledTimes(4)

  // chat-4 is still queued for a permit; hiding its last viewer cancels it before it starts.
  scheduler.cancelPending('chat-4')
  gates.get('chat-0')?.()
  await vi.advanceTimersByTimeAsync(0)
  expect(run).toHaveBeenCalledTimes(4)

  // Showing chat-4 again later can still run.
  scheduler.request('chat-4')
  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  expect(run).toHaveBeenCalledTimes(5)
  expect(run.mock.calls[4]?.[0]).toBe('chat-4')
})

function makeReadsHarness(sessionIds: readonly string[]) {
  const reconcile = vi.fn(async (_input: unknown) => {})
  const sessionsMap = new Map(sessionIds.map((id) => [id, { journal: { name: id } }]))
  const watchers = new Map<string, Set<(hint: { kind: string }) => void>>()
  const sessions = Object.assign(sessionsMap, {
    observeConversationPublications: (id: string, o: { next: (h: { kind: string }) => void }) => {
      const set = watchers.get(id) ?? new Set()
      set.add(o.next)
      watchers.set(id, set)
      return () => {
        set.delete(o.next)
        if (set.size === 0) {
          watchers.delete(id)
        }
      }
    }
  })
  const { logger } = recordingStructuredAgentSessionLogger()
  const context = {
    deps: {
      store: {
        getConversation: (sessionId: string) => ({
          sessionId,
          provider: 'antigravity',
          location: { workspaceId: 'ws' },
          ownerObservation: {
            unreconciled: false,
            claimStatus: 'released',
            ownerProcess: null,
            reservedSpawnToken: null,
            handoffStage: null,
            handoffOperationId: null
          },
          providerHandleChain: []
        })
      },
      logger,
      agents: {
        registration: () => ({
          adapter: { reconcileAtRestHistory: reconcile }
        })
      }
    },
    sessions,
    serialize: vi.fn(),
    runtimeState: { startFlights: { has: () => false } },
    conversation: async (id: string) => sessionsMap.get(id)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: subscribe reads only these fields.
  const reads = createStructuredAgentSessionConversationReads(() => context as never)
  return { reads, reconcile, watchers }
}

it('rapidly cycling 50 tabs settles only the active tab and leaves zero timers or watchers', async () => {
  const ids = Array.from({ length: 50 }, (_, index) => `tab-${index}`)
  const { reads, reconcile, watchers } = makeReadsHarness(ids)
  let currentUnsub: (() => void) | null = null

  for (const id of ids) {
    currentUnsub?.()
    currentUnsub = await reads.subscribe(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal subscribe input for test.
      { id: `sub-${id}`, sessionId: id, liveTextViewer: `v-${id}`, liveTextShown: true } as never,
      { subscribe: async () => () => {} }
    )
    await vi.advanceTimersByTimeAsync(10)
  }

  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  expect(reconcile).toHaveBeenCalledTimes(1)
  expect(reconcile.mock.calls[0]?.[0]).toMatchObject({ record: { sessionId: 'tab-49' } })
  expect(watchers.size).toBe(1)

  currentUnsub?.()
  expect(vi.getTimerCount()).toBe(0)
})

it('preserves immediate live-text delivery, isolates concurrent readers, and keeps legacy/mobile post-open checks', async () => {
  const { reads, reconcile } = makeReadsHarness(['chat-shared', 'chat-legacy'])
  const liveTextCalls: boolean[] = []
  let reportShownA: ((shown: boolean) => void) | undefined

  const background = {
    subscribed: 0,
    async subscribe(wrapped: { onLiveTextShown?: (set: (shown: boolean) => void) => void }) {
      this.subscribed += 1
      wrapped.onLiveTextShown?.((shown) => liveTextCalls.push(shown))
      return () => {}
    }
  }
  const unsubA = await reads.subscribe(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal subscribe input for test.
    {
      id: 'sub-a',
      sessionId: 'chat-shared',
      liveTextViewer: 'v-a',
      liveTextShown: true,
      onLiveTextShown: (set: (shown: boolean) => void) => {
        reportShownA = set
      }
    } as never,
    background
  )
  const unsubB = await reads.subscribe(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal subscribe input for test.
    {
      id: 'sub-b',
      sessionId: 'chat-shared',
      liveTextViewer: 'v-b',
      liveTextShown: true
    } as never,
    background
  )

  // Closing one concurrent active viewer leaves the other's pending refresh intact.
  expect(background.subscribed).toBe(2)
  unsubA()
  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  expect(reconcile).toHaveBeenCalledTimes(1)

  // A stale shown=true callback on the closed subscriber cannot schedule a new refresh.
  await vi.advanceTimersByTimeAsync(COOLDOWN_MS)
  reportShownA?.(true)
  expect(liveTextCalls).toEqual([true])
  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  expect(reconcile).toHaveBeenCalledTimes(1)
  unsubB()

  // Fresh shown=true reports (including focus while already shown) deliver live-text immediately and schedule refresh.
  let reportShownC: ((shown: boolean) => void) | undefined
  const unsubC = await reads.subscribe(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal subscribe input for test.
    {
      id: 'sub-c',
      sessionId: 'chat-shared',
      liveTextViewer: 'v-c',
      liveTextShown: true,
      onLiveTextShown: (set: (shown: boolean) => void) => {
        reportShownC = set
      }
    } as never,
    {
      subscribe: async (wrapped) => {
        wrapped.onLiveTextShown?.((shown) => liveTextCalls.push(shown))
        return () => {}
      }
    }
  )
  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  expect(reconcile).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(COOLDOWN_MS)
  reportShownC?.(true)
  expect(liveTextCalls).toEqual([true, true])
  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  expect(reconcile).toHaveBeenCalledTimes(3)
  unsubC()

  // Legacy/mobile subscribe without viewer bits keeps its post-open check.
  const unsubLegacy = await reads.subscribe(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal legacy subscribe input.
    { id: 'sub-legacy', sessionId: 'chat-legacy' } as never,
    { subscribe: async () => () => {} }
  )
  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  expect(reconcile).toHaveBeenCalledTimes(4)
  unsubLegacy()
  expect(vi.getTimerCount()).toBe(0)
})

it('skips and aborts at-rest refresh while a rewind is prepared or provider-succeeded', async () => {
  const reconcile = vi.fn(async () => {})
  const { logger } = recordingStructuredAgentSessionLogger()
  const baseRecord = {
    sessionId: 'chat-rewind',
    provider: 'antigravity',
    currentFence: 1,
    location: { workspaceId: 'ws' },
    ownerObservation: {
      unreconciled: false,
      claimStatus: 'released',
      ownerProcess: null,
      reservedSpawnToken: null,
      handoffStage: null,
      handoffOperationId: null
    },
    providerHandleChain: []
  }
  let currentRecord: Record<string, unknown> = { ...baseRecord, rewind: { phase: 'prepared' } }
  const context = {
    deps: {
      store: { getConversation: () => currentRecord },
      logger,
      agents: { registration: () => ({ adapter: { reconcileAtRestHistory: reconcile } }) }
    },
    sessions: new Map([['chat-rewind', { journal: {} }]]),
    isStarting: () => false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies fields read by refresh.
  await refreshOpenStructuredAgentSessionAtRestHistory(context as never, 'chat-rewind')
  currentRecord = { ...baseRecord, rewind: { phase: 'provider-succeeded' } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies fields read by refresh.
  await refreshOpenStructuredAgentSessionAtRestHistory(context as never, 'chat-rewind')
  expect(reconcile).not.toHaveBeenCalled()

  currentRecord = baseRecord
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies fields read by authority check.
  const assertCurrent = buildAtRestAuthorityCheck(context.deps.store as never, baseRecord as never)
  expect(() => assertCurrent()).not.toThrow()
  currentRecord = { ...baseRecord, rewind: { phase: 'prepared' } }
  expect(() => assertCurrent()).toThrow('session-authority-changed')
  currentRecord = { ...baseRecord, rewind: { phase: 'provider-succeeded' } }
  expect(() => assertCurrent()).toThrow('session-authority-changed')
})

it('does not schedule refresh when onLiveTextShown(false) fires before subscribe resolves', async () => {
  const { reads, reconcile } = makeReadsHarness(['chat-race'])
  const pending = deferred()
  let reportShown: ((shown: boolean) => void) | undefined

  const subscribePromise = reads.subscribe(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal subscribe input for test.
    {
      id: 'sub-race',
      sessionId: 'chat-race',
      liveTextViewer: 'v-race',
      liveTextShown: true,
      onLiveTextShown: (set: (shown: boolean) => void) => {
        reportShown = set
      }
    } as never,
    {
      subscribe: async (wrapped) => {
        wrapped.onLiveTextShown?.(() => {})
        reportShown?.(false)
        await pending.promise
        return () => {}
      }
    }
  )

  pending.resolve()
  const unsub = await subscribePromise
  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  expect(reconcile).not.toHaveBeenCalled()
  unsub()
  expect(vi.getTimerCount()).toBe(0)
})
