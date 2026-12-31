// Perf contract for #47783: chats waiting on unreachable daemon starts share one retry timer and
// one 5 min cadence, and no timer is left once no chat waits (per-start or per-chat timers, per-start
// cadences, or a timer kept after the last close fail it).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  beginProviderRelayRunAsk,
  noteProviderRelayRunVerdict
} from '../../../provider-relay/provider-relay-launch-inventory'
import * as relays from '../../../provider-relay/app-provider-relays'
import type { ProviderRelayRunRecord } from '../../../provider-relay/app-provider-relays'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { StructuredAgentSessionKeptOpens } from './structured-agent-session-kept-open-reconciler'

vi.mock('../../../provider-relay/app-provider-relays', { spy: true })

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function waitingChats(chats: number, starts: number) {
  const records = new Map<string, ProviderRelayRunRecord>()
  const sessions = new Map<string, StructuredAgentSessionHostSession>()
  for (let i = 0; i < chats; i += 1) {
    const sessionId = `chat-${i}`
    records.set(sessionId, {
      sessionId,
      provider: 'codex',
      location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
      lastRunPlacement: {
        fence: 1,
        kind: 'relayed',
        relayId: `relay-${i}`,
        daemon: { instance: `start-${i % starts}`, pid: 100 + (i % starts), startedAtMs: 1 },
        agent: { hostId: 'host', pid: 1000 + i, processStartTimeMs: 1, spawnToken: `t-${i}` }
      }
    })
    const open = { child: null, journal: { cursor: () => ({ sequence: 0 }) } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reconciler reads only the journal cursor and child of an open session.
    sessions.set(sessionId, open as unknown as StructuredAgentSessionHostSession)
    noteProviderRelayRunVerdict(sessionId, beginProviderRelayRunAsk(sessionId), 'unknown')
  }
  return { records, sessions }
}

it('keeps one retry timer for every waiting chat on every unreachable start, and none once none waits', () => {
  for (const [chats, starts] of [
    [10, 2],
    [100, 20]
  ]) {
    const { records, sessions } = waitingChats(chats, starts)
    const keptOpens = new StructuredAgentSessionKeptOpens({
      sessions,
      serialize: (_id, task) => task(),
      trackStart: (start) => start,
      record: (id) => records.get(id) ?? null,
      fence: () => 1,
      settle: async () => {},
      reattachKept: async () => 'attached',
      logger: { warn: () => {} }
    })
    expect(vi.getTimerCount()).toBe(0)

    for (const [id, session] of sessions) {
      keptOpens.adopted(id, session)
    }
    expect(vi.getTimerCount()).toBe(1)

    for (const id of sessions.keys()) {
      keptOpens.closed(id)
    }
    expect(vi.getTimerCount()).toBe(0)
    keptOpens.dispose()
  }
})

it('shares one five-minute retry cadence across staggered daemon starts', async () => {
  // A real process probe can outlast the fake clock’s entire warm-up hour.
  vi.spyOn(relays, 'providerRelayRunLiveness').mockResolvedValue('unknown')
  const { records, sessions } = waitingChats(20, 20)
  const asks = new Map<number, Set<string>>()
  const keptOpens = new StructuredAgentSessionKeptOpens({
    sessions,
    serialize: (_id, task) => task(),
    trackStart: (start) => start,
    record: (id) => {
      const now = Date.now()
      const tick = asks.get(now) ?? new Set<string>()
      tick.add(id)
      asks.set(now, tick)
      return records.get(id) ?? null
    },
    fence: () => 1,
    settle: async () => {},
    reattachKept: async () => 'attached',
    logger: { warn: () => {} }
  })
  try {
    for (const [id, session] of sessions) {
      keptOpens.adopted(id, session)
      await vi.advanceTimersByTimeAsync(37_000)
    }

    await vi.advanceTimersByTimeAsync(60 * 60_000)
    asks.clear()
    await vi.advanceTimersByTimeAsync(60 * 60_000)

    const starts = new Set(sessions.keys())
    const ticks = [...asks.keys()]
    expect(ticks).toHaveLength(12)
    for (const [index, at] of ticks.entries()) {
      expect(at - ticks[0]).toBe(index * 300_000)
      expect(asks.get(at)).toEqual(starts)
    }
  } finally {
    keptOpens.dispose()
  }
})

/** Asks and reattaches, in seconds from now; a reattach times out after 10 s unless it is `busy`. */
async function timedOutChat(
  says: (second: number) => 'kept' | 'unknown',
  seconds: number,
  busy: number[] = []
) {
  const from = Date.now()
  const now = () => (Date.now() - from) / 1000
  const asks: number[] = []
  const reattaches: number[] = []
  vi.spyOn(relays, 'providerRelayRunLiveness').mockImplementation(async () => {
    asks.push(now())
    return says(now())
  })
  const { records, sessions } = waitingChats(1, 1)
  const keptOpens = new StructuredAgentSessionKeptOpens({
    sessions,
    serialize: (_id, task) => task(),
    trackStart: (start) => start,
    record: (id) => records.get(id) ?? null,
    fence: () => 1,
    settle: async () => {},
    reattachKept: async () => {
      if (busy.includes(reattaches.push(now()))) {
        return 'busy'
      }
      // ast-grep-ignore: test-no-real-time-wait -- runs on the fake clock.
      await new Promise((resolve) => setTimeout(resolve, 10_000))
      return 'timed-out'
    },
    logger: { warn: () => {} }
  })
  for (const [id, session] of sessions) {
    keptOpens.adopted(id, session)
  }
  await vi.advanceTimersByTimeAsync(seconds * 1000)
  keptOpens.dispose()
  return { asks, reattaches }
}

it('retries within 15 s of a timeout that ends after a long backoff was set, also while busy', async () => {
  const says = (second: number) => (second < 130 ? 'unknown' : 'kept')
  const { reattaches } = await timedOutChat(says, 600, [2, 3])
  expect(reattaches.slice(0, 5)).toEqual([254, 279, 294, 309, 324])
})

it('goes back to the five-minute cadence when a start stops answering after a timeout', async () => {
  const { asks } = await timedOutChat((second) => (second < 60 ? 'kept' : 'unknown'), 31 * 60)
  expect(asks).toEqual([2, 14, 29, 44, 59, 74, 330, 600, 900, 1200, 1500, 1800])
})
