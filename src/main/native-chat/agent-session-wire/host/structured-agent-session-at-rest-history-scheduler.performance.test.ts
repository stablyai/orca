// Perf contract: opening a chat never waits on external history, and refreshes stay bounded,
// coalesced and fully cancelled on close or host stop (#703, #37263, #43833).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
  await expect(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: subscribe forwards the input unchanged.
    reads.subscribe({ sessionId: 'chat-a' } as never, { subscribe: async () => unsubscribe })
  ).resolves.toBe(unsubscribe)
  expect(hung).not.toHaveBeenCalled()
  expect(serialize).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(SETTLE_MS)
  expect(hung).toHaveBeenCalledTimes(1)
  expect(serialize).not.toHaveBeenCalled()

  // Closing the chat drops the provider's cached stamp.
  observers.forEach((next) => next({ kind: 'detach' }))
  expect(forget).toHaveBeenCalledWith('chat-a')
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
