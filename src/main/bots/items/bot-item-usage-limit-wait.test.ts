import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { BotItemLinkView, BotItemWorkerState } from '#shared/bots/items/bot-items'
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

  function setup(
    workers: Workers,
    wrapRemote: (base: BotItemUsageLimitStore) => BotItemUsageLimitStore | null = (base) => base
  ) {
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
      store: () => wrapRemote(remote(store, down)),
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

  it('runs a recheck that lands as a pass ends', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let reached!: () => void
    const atLastAwait = new Promise<void>((resolve) => {
      reached = resolve
    })
    let waitCalls = 0
    let waitUidCalls = 0
    let workUidCalls = 0
    const { waits } = setup({ ctx_a: { session: 'a', state: 'working' } }, (base) => ({
      ...base,
      usageLimitWaitUids: async () => {
        waitUidCalls++
        return base.usageLimitWaitUids()
      },
      workingDispatchItemUids: async () => {
        workUidCalls++
        return base.workingDispatchItemUids()
      },
      usageLimitWait: async (...args) => {
        const result = await base.usageLimitWait(...args)
        if (++waitCalls === 1) {
          reached()
          await gate
        }
        return result
      }
    }))
    waits.saw(
      { type: 'snapshot', sessions: [summary('a', { resetsAt: NOW + HOUR, state: 'off' })] },
      NOW
    )
    await atLastAwait
    release()
    // Lands after the pass's last await, as its loop exits and before the outer finally clears running.
    await Promise.resolve()
      .then(() => undefined)
      .then(() => undefined)
      .then(() => undefined)
      .then(() => undefined)
      .then(() => waits.recheck())
    await waits.settled()
    expect(workUidCalls).toBe(2)
    expect(waitUidCalls).toBe(2)
  })

  it('runs a later recheck after a pass with no store returns early', async () => {
    let available = false
    let waitUidCalls = 0
    let workUidCalls = 0
    const { waits } = setup({ ctx_a: { session: 'a', state: 'working' } }, (base) => {
      if (!available) {
        return null
      }
      return {
        ...base,
        usageLimitWaitUids: async () => {
          waitUidCalls++
          return base.usageLimitWaitUids()
        },
        workingDispatchItemUids: async () => {
          workUidCalls++
          return base.workingDispatchItemUids()
        }
      }
    })
    waits.saw(
      { type: 'snapshot', sessions: [summary('a', { resetsAt: NOW + HOUR, state: 'off' })] },
      NOW
    )
    await waits.settled()
    expect(waitUidCalls).toBe(0)
    expect(Reflect.get(waits, 'running')).toBeNull()
    expect(Reflect.get(waits, 'again')).toBe(false)
    available = true
    waits.recheck()
    await waits.settled()
    expect(waitUidCalls).toBe(1)
    expect(workUidCalls).toBe(1)
    expect(Reflect.get(waits, 'again')).toBe(false)
    expect(Reflect.get(waits, 'running')).toBeNull()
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

  it('clears usage-limit wait immediately when live agent quota is replenished', async () => {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)
    const { uid } = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Resume on replenish',
        status: 'working',
        links: [{ kind: 'dispatch', ref: 'ctx_codex' }]
      },
      BOT
    )
    let quotaAvailable = false
    const waits = new BotItemUsageLimitWaits({
      store: () => remote(store, { writes: false }),
      join: {
        readLinkedWorkers: async () => new Map<string, WorkerRead>(),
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
      sessionOf: () => 'codex-session',
      root: (sessionId) => sessionId,
      isAgentQuotaAvailable: (agent) => agent === 'codex' && quotaAvailable,
      changed: () => {}
    })
    const note = () => {
      const item = store.get(uid)!
      const event =
        item.waitEvent === null ? undefined : store.events(uid, item.waitEvent - 1, 1)[0]
      return item.status === 'waiting' ? String(event?.data.note) : item.status
    }
    const codexStop: AgentSessionStatusSummary = {
      ...summary('codex-session', { resetsAt: NOW + HOUR, state: 'off' }),
      agent: 'codex'
    }
    waits.saw({ type: 'snapshot', sessions: [codexStop] }, NOW)
    await waits.settled()
    expect(note()).toMatch(/usage resets/)

    quotaAvailable = true
    waits.recheck(NOW)
    await waits.settled()
    expect(note()).toBe('working')
  })
})
