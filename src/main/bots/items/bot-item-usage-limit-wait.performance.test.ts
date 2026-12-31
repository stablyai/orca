// Guards PR #89603: naming-only snapshots must do zero store/RPC/fs/root work at scale (N=100, N=1,000)
// and leave host subscriptions cleanly torn down across host swap and stop().
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '#shared/agent-session/agent-session-wire'
import type { BotItemLinkView } from '#shared/bots/items/bot-items'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { type BotItemUsageLimitStore, BotItemUsageLimitWaits } from './bot-item-usage-limit-wait'
import type { BotItemBotActor } from './bot-items-input'
import type { WorkerRead } from './bot-items-link-join'
import type { BotItemLinkRecord } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot', chatId: 'home' }
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 10, 22, 12)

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

function countingRemote(
  store: BotItemsStore,
  counts: UsageLimitOpCounts,
  io: ReturnType<typeof countIo>
): BotItemUsageLimitStore {
  return {
    workingDispatchItemUids: io.wrap('sql', async () => {
      counts.workingDispatchItemUids += 1
      return store.workingDispatchItemUids()
    }),
    viewRows: io.wrap('sql', async (uids) => {
      counts.viewRows += 1
      return store.viewRows(uids)
    }),
    usageLimitWait: io.wrap('sql', async (...args) => {
      counts.usageLimitWait += 1
      return store.usageLimitWait(...args)
    }),
    usageLimitWaitUids: io.wrap('sql', async () => {
      counts.usageLimitWaitUids += 1
      return store.usageLimitWaitUids()
    })
  }
}

describe('usage-limit Waiting performance contract', () => {
  let io: ReturnType<typeof countIo>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    io = countIo()
  })

  afterEach(() => {
    io.restore()
    setStructuredAgentSessionHost(null)
    vi.useRealTimers()
  })

  async function seedWaitingItem(size: number) {
    const store = BotItemsStore.open(':memory:')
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
    const remoteStore = countingRemote(store, counts, io)
    const readLinkedWorkers = io.wrap('rpc', async () => {
      counts.readLinkedWorkers += 1
      return new Map<string, WorkerRead>()
    })
    const waits = new BotItemUsageLimitWaits({
      store: () => remoteStore,
      join: {
        readLinkedWorkers,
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
    const note = () => {
      const item = store.get(uid)!
      const event =
        item.waitEvent === null ? undefined : store.events(uid, item.waitEvent - 1, 1)[0]
      return item.status === 'waiting' ? String(event?.data.note) : item.status
    }

    const firstHost = installStatusHost()
    waits.start()
    expect(firstHost.stats()).toEqual({ opens: 1, closes: 0, active: 1, rowsOnlyFlags: [true] })

    const sessions = Array.from({ length: size }, (_, index) =>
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
      root: size
    })
    resetCounts()
    return { store, uid, waits, counts, resetCounts, note, firstHost, sessions }
  }

  function cleanupSeed(state: { waits: BotItemUsageLimitWaits; store: BotItemsStore }) {
    state.waits.stop()
    setStructuredAgentSessionHost(null)
    state.store.dispose()
  }

  it('does zero I/O or store work across N=100 and N=1,000 naming-only snapshots', async () => {
    await expectIoAtScale(
      (size) => seedWaitingItem(size),
      async ({ waits, counts, note, firstHost }, size) => {
        for (let index = 0; index < size; index += 1) {
          firstHost.emit({
            type: 'snapshot',
            sessions: [],
            namingActiveSessionIds: [],
            conversationNames: [
              { sessionId: `root-${index}`, conversationName: `Renamed ${index}` }
            ]
          })
          await waits.settled()
        }
        expect(counts).toEqual(ZERO_OPS)
        expect(note()).toMatch(/usage resets/)
      },
      { io, n: 100, ceiling: { fs: 0, rpc: 0, sql: 0 }, cleanup: cleanupSeed }
    )
  })

  it('keeps removal, host-swap recovery, and stop teardown bounded at N=100 and N=1,000', async () => {
    await expectIoAtScale(
      (size) => seedWaitingItem(size),
      async ({ store, uid, waits, counts, resetCounts, note, firstHost, sessions }) => {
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
        expect(secondHost.stats()).toEqual({
          opens: 1,
          closes: 0,
          active: 1,
          rowsOnlyFlags: [true]
        })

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
        expect(secondHost.stats()).toEqual({
          opens: 1,
          closes: 1,
          active: 0,
          rowsOnlyFlags: [true]
        })
        const thirdHost = installStatusHost()
        expect(thirdHost.stats()).toEqual({ opens: 0, closes: 0, active: 0, rowsOnlyFlags: [] })
        secondHost.emit({ type: 'snapshot', sessions })
        waits.recheck()
        waits.tick(NOW + 2 * HOUR)
        await waits.settled()
        expect(counts).toEqual(ZERO_OPS)
      },
      { io, n: 100, ceiling: { fs: 0, rpc: 1, sql: 7 }, cleanup: cleanupSeed }
    )
  })
})
