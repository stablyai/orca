import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '#shared/agent-session/agent-session-wire'
import type { BotItemLinkView, BotItemWorkerState } from '#shared/bots/items/bot-items'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { type BotItemUsageLimitStore, BotItemUsageLimitWaits } from './bot-item-usage-limit-wait'
import type { BotItemBotActor } from './bot-items-input'
import type { WorkerRead } from './bot-items-link-join'
import type { BotItemLinkRecord } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot', chatId: 'home' }
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 10, 22, 12)

/** The store as the host reaches it: every call async; `down` fails its writes, as a busy file would. */
function remote(store: BotItemsStore, down: { writes: boolean }): BotItemUsageLimitStore {
  return {
    workingDispatchItemUids: async () => store.workingDispatchItemUids(),
    viewRows: async (uids) => store.viewRows(uids),
    usageLimitWait: async (...args) => {
      if (down.writes) {
        throw new Error('database is locked')
      }
      return store.usageLimitWait(...args)
    },
    usageLimitWaitUids: async () => store.usageLimitWaitUids()
  }
}

function summary(
  sessionId: string,
  cut?: { resetsAt: number; continueAt?: number; state: 'scheduled' | 'off' | 'cancelled' },
  updatedAt = NOW
): AgentSessionStatusSummary {
  return {
    sessionId,
    workspaceId: 'shared-worktree',
    agent: 'claude',
    status: null,
    latestPrompt: '',
    updatedAt,
    ...(cut ? { usageLimitContinue: { turnItemId: 't', ...cut } } : {})
  }
}

describe('usage-limit Waiting', () => {
  const stores: BotItemsStore[] = []
  afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

  /** One item, its workers by Dispatch with each one's session and state. */
  type Workers = Record<string, { session: string; state: BotItemWorkerState }>

  function setup(workers: Workers) {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)
    const { uid } = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Ship it',
        status: 'working',
        links: Object.keys(workers).map((ref) => ({ kind: 'dispatch' as const, ref }))
      },
      BOT
    )
    const down = { writes: false }
    const readLinkedWorkers = vi.fn(
      async (_refs: readonly string[]) => new Map<string, WorkerRead>()
    )
    const waits = new BotItemUsageLimitWaits({
      store: () => remote(store, down),
      join: {
        readLinkedWorkers,
        linkView: (link: BotItemLinkRecord): BotItemLinkView => ({
          kind: 'dispatch',
          ref: link.ref,
          latest: null,
          title: null,
          state: workers[link.ref]!.state,
          host: null,
          startedAt: null,
          settledAt: null,
          report: null,
          pr: null
        })
      },
      sessionOf: (dispatchId) => workers[dispatchId]?.session ?? null,
      // `a2` continues `a`'s lineage.
      root: (sessionId) => sessionId.replace(/\d+$/, ''),
      changed: () => {}
    })
    const note = () => {
      const item = store.get(uid)!
      const event =
        item.waitEvent === null ? undefined : store.events(uid, item.waitEvent - 1, 1)[0]
      return item.status === 'waiting' ? String(event?.data.note) : item.status
    }
    return { store, uid, waits, note, down, readLinkedWorkers }
  }

  it.each([false, true])(
    'uses the worker linked during a lookup before recording a wait (new worker stopped: %s)',
    async (stopped) => {
      const workers: Workers = { first: { session: 'a', state: 'working' } }
      const { store, uid, waits, readLinkedWorkers } = setup(workers)
      readLinkedWorkers.mockImplementationOnce(async () => {
        workers.second = { session: 'b', state: 'working' }
        store.link(uid, [{ kind: 'dispatch', ref: 'second' }], BOT)
        return new Map<string, WorkerRead>()
      })
      const first = summary('a', { resetsAt: NOW + 2 * HOUR, state: 'off' })
      const second = stopped
        ? summary('b', { resetsAt: NOW + HOUR, continueAt: NOW + HOUR, state: 'scheduled' })
        : summary('b')
      waits.saw({ type: 'snapshot', sessions: [first, second] }, NOW)
      await waits.settled()
      // No change notification was delivered during the lookup.
      waits.tick(NOW + 60_000)
      await waits.settled()

      const moves = store.events(uid, 0, 10).filter((event) => event.kind === 'status')
      expect(moves.map((event) => event.data.note)).toEqual(
        stopped ? [expect.stringMatching(/^Claude continues /)] : []
      )
      expect(store.get(uid)?.status).toBe(stopped ? 'waiting' : 'working')
    }
  )

  it('goes back to In progress on the first snapshot after a restart once its stop is gone', async () => {
    const { store, uid, waits, note } = setup({ ctx_a: { session: 'a', state: 'working' } })
    store.usageLimitWait(uid, 'Claude usage resets Nov 22, 1:00 PM')
    expect(note()).toMatch(/usage resets/)
    waits.saw({ type: 'snapshot', sessions: [summary('a')] }, NOW)
    await waits.settled()
    expect(note()).toBe('working')
  })

  it('tries a failed pass that cleared the last stop again on the next tick', async () => {
    const { waits, note, down } = setup({ ctx_a: { session: 'a', state: 'working' } })
    waits.saw(
      { type: 'snapshot', sessions: [summary('a', { resetsAt: NOW + HOUR, state: 'off' })] },
      NOW
    )
    await waits.settled()
    expect(note()).toMatch(/usage resets/)
    down.writes = true
    waits.saw({ type: 'status', session: summary('a') }, NOW)
    await waits.settled()
    expect(note()).toMatch(/usage resets/)
    down.writes = false
    waits.tick(NOW + 60_000)
    await waits.settled()
    expect(note()).toBe('working')
  })

  it('keeps usage-limit waits across rename and empty snapshots until the stop clears or is removed', async () => {
    const { store, uid, waits, note } = setup({ ctx_a: { session: 'a', state: 'working' } })
    waits.saw(
      { type: 'snapshot', sessions: [summary('a', { resetsAt: NOW + HOUR, state: 'off' })] },
      NOW
    )
    await waits.settled()
    expect(note()).toMatch(/usage resets/)

    // Renaming any chat broadcasts a naming-only snapshot with empty rows.
    waits.saw(
      {
        type: 'snapshot',
        sessions: [],
        namingActiveSessionIds: [],
        conversationNames: [{ sessionId: 'other', conversationName: 'Renamed chat' }]
      },
      NOW
    )
    await waits.settled()
    expect(note()).toMatch(/usage resets/)

    // A later empty status snapshot merges like the status fold instead of dropping retained stops.
    waits.saw({ type: 'snapshot', sessions: [] }, NOW)
    await waits.settled()
    expect(note()).toMatch(/usage resets/)
    expect(store.events(uid, 0, 10).filter((event) => event.kind === 'status')).toHaveLength(1)

    waits.saw({ type: 'removed', sessionIds: ['a'] }, NOW)
    await waits.settled()
    expect(note()).toBe('working')
  })
})

type UsageLimitOpCounts = {
  usageLimitWaitUids: number
  workingDispatchItemUids: number
  viewRows: number
  usageLimitWait: number
  readLinkedWorkers: number
  changed: number
  root: number
}

const ZERO_OPS: UsageLimitOpCounts = {
  usageLimitWaitUids: 0,
  workingDispatchItemUids: 0,
  viewRows: 0,
  usageLimitWait: 0,
  readLinkedWorkers: 0,
  changed: 0,
  root: 0
}

type StatusSubscription = {
  id: string
  rowsOnly?: boolean
  emit: (event: AgentSessionStatusEvent) => void
}

function installStatusHost() {
  const subscribers = new Set<StatusSubscription>()
  const rowsOnlyFlags: (boolean | undefined)[] = []
  let opens = 0
  let closes = 0
  const host = {
    subscribeStatus(sub: StatusSubscription): () => void {
      opens += 1
      rowsOnlyFlags.push(sub.rowsOnly)
      subscribers.add(sub)
      let closed = false
      return () => {
        if (closed) {
          return
        }
        closed = true
        closes += 1
        subscribers.delete(sub)
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BotItemUsageLimitWaits and the registry read only `subscribeStatus` (and optional `reads`).
  setStructuredAgentSessionHost(host as never)
  return {
    emit(event: AgentSessionStatusEvent): void {
      for (const sub of subscribers) {
        sub.emit(event)
      }
    },
    stats: () => ({ opens, closes, active: subscribers.size, rowsOnlyFlags: [...rowsOnlyFlags] })
  }
}

function countingRemote(store: BotItemsStore, counts: UsageLimitOpCounts): BotItemUsageLimitStore {
  return {
    workingDispatchItemUids: async () => {
      counts.workingDispatchItemUids += 1
      return store.workingDispatchItemUids()
    },
    viewRows: async (uids) => {
      counts.viewRows += 1
      return store.viewRows(uids)
    },
    usageLimitWait: async (...args) => {
      counts.usageLimitWait += 1
      return store.usageLimitWait(...args)
    },
    usageLimitWaitUids: async () => {
      counts.usageLimitWaitUids += 1
      return store.usageLimitWaitUids()
    }
  }
}

describe('usage-limit Waiting scale contract', () => {
  const stores: BotItemsStore[] = []
  const activeWaits: BotItemUsageLimitWaits[] = []

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    activeWaits.splice(0).forEach((waits) => waits.stop())
    setStructuredAgentSessionHost(null)
    vi.useRealTimers()
    stores.splice(0).forEach((store) => store.dispose())
  })

  // Guards PR #89603: naming-only snapshots must do zero store/worker/root work at scale and leave teardown clean.
  it.each([100, 1_000])(
    'does zero store work across %i naming-only snapshots and tears down cleanly on host swap and stop',
    async (count) => {
      const store = BotItemsStore.open(':memory:')
      stores.push(store)
      const { uid } = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: null },
          title: 'Ship it',
          status: 'working',
          links: [{ kind: 'dispatch', ref: 'ctx_0' }]
        },
        BOT
      )
      const counts: UsageLimitOpCounts = { ...ZERO_OPS }
      const resetCounts = () => Object.assign(counts, ZERO_OPS)
      const waits = new BotItemUsageLimitWaits({
        store: () => countingRemote(store, counts),
        join: {
          readLinkedWorkers: async () => {
            counts.readLinkedWorkers += 1
            return new Map<string, WorkerRead>()
          },
          linkView: (link: BotItemLinkRecord): BotItemLinkView => ({
            kind: 'dispatch',
            ref: link.ref,
            latest: null,
            title: null,
            state: 'working',
            host: null,
            startedAt: null,
            settledAt: null,
            report: null,
            pr: null
          })
        },
        sessionOf: (dispatchId) => (dispatchId === 'ctx_0' ? 'root-0' : null),
        root: (sessionId) => {
          counts.root += 1
          return sessionId
        },
        changed: (items) => {
          counts.changed += items.length
        }
      })
      activeWaits.push(waits)
      const note = () => {
        const item = store.get(uid)!
        const event =
          item.waitEvent === null ? undefined : store.events(uid, item.waitEvent - 1, 1)[0]
        return item.status === 'waiting' ? String(event?.data.note) : item.status
      }

      const firstHost = installStatusHost()
      waits.start()
      expect(firstHost.stats()).toEqual({ opens: 1, closes: 0, active: 1, rowsOnlyFlags: [true] })

      const sessions = Array.from({ length: count }, (_, index) =>
        summary(`root-${index}`, { resetsAt: NOW + HOUR, state: 'off' })
      )
      firstHost.emit({ type: 'snapshot', sessions })
      await waits.settled()
      expect(note()).toMatch(/usage resets/)
      expect(counts).toEqual({
        usageLimitWaitUids: 1,
        workingDispatchItemUids: 1,
        viewRows: 1,
        usageLimitWait: 1,
        readLinkedWorkers: 1,
        changed: 1,
        root: count
      })

      resetCounts()
      for (let index = 0; index < count; index += 1) {
        firstHost.emit({
          type: 'snapshot',
          sessions: [],
          namingActiveSessionIds: [],
          conversationNames: [{ sessionId: `root-${index}`, conversationName: `Renamed ${index}` }]
        })
        await waits.settled()
      }
      expect(counts).toEqual(ZERO_OPS)
      expect(note()).toMatch(/usage resets/)

      firstHost.emit({ type: 'removed', sessionIds: ['root-0'] })
      await waits.settled()
      expect(note()).toBe('working')
      expect(counts).toEqual({
        usageLimitWaitUids: 1,
        workingDispatchItemUids: 1,
        viewRows: 1,
        usageLimitWait: 1,
        readLinkedWorkers: 1,
        changed: 1,
        root: 0
      })

      // Re-seed a persisted wait so host swap + ordinary empty startup snapshot verifies recovery and cut teardown.
      store.usageLimitWait(uid, 'Claude usage resets Nov 22, 1:00 PM')
      const secondHost = installStatusHost()
      expect(firstHost.stats()).toEqual({ opens: 1, closes: 1, active: 0, rowsOnlyFlags: [true] })
      expect(secondHost.stats()).toEqual({ opens: 1, closes: 0, active: 1, rowsOnlyFlags: [true] })

      resetCounts()
      secondHost.emit({ type: 'snapshot', sessions: [] })
      await waits.settled()
      expect(note()).toBe('working')
      expect(counts).toEqual({
        usageLimitWaitUids: 1,
        workingDispatchItemUids: 0,
        viewRows: 1,
        usageLimitWait: 1,
        readLinkedWorkers: 0,
        changed: 1,
        root: 0
      })

      resetCounts()
      waits.stop()
      expect(secondHost.stats()).toEqual({ opens: 1, closes: 1, active: 0, rowsOnlyFlags: [true] })
      const thirdHost = installStatusHost()
      expect(thirdHost.stats()).toEqual({ opens: 0, closes: 0, active: 0, rowsOnlyFlags: [] })
      secondHost.emit({ type: 'snapshot', sessions })
      waits.recheck()
      waits.tick(NOW + 2 * HOUR)
      await waits.settled()
      expect(counts).toEqual(ZERO_OPS)
    }
  )
})
