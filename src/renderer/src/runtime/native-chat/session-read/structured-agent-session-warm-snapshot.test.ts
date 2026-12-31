// Catches warm-snapshot eviction truncating a kept leftPage down to 40 rows (forcing a short tail on reopen).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionHistoryPage,
  AgentSessionSubscribeEvent
} from '#shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type * as HistoryRetentionModule from '#shared/agent-session/view/live-read/structured-agent-session-history-retention'
import type * as WarmSnapshotModule from './structured-agent-session-warm-snapshot'
import { createReadOwner } from './structured-agent-session-read-owner-create'
import {
  getOrCreateStructuredReadOwner,
  resetStructuredAgentSessionReadOwnersForTests
} from './structured-agent-session-read-owner-registry'
import {
  buildCompactWarmReadSnapshot,
  MAX_WARM_SNAPSHOT_ENTRY_BYTES as CAP
} from './structured-agent-session-warm-snapshot'
import type { StructuredAgentSessionReadSnapshot as Snap } from './structured-agent-session-read-owner-contract'
import type { AppState } from '@/store/types'

type Deliver = (event: AgentSessionSubscribeEvent) => void
const host = vi.hoisted(() => ({
  subscribe: vi.fn<(t: unknown, s: string, d: Deliver) => Promise<{ unsubscribe: () => void }>>(),
  inCompact: 0,
  compactTrials: 0
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSession: (t: unknown, s: string, d: Deliver) => host.subscribe(t, s, d)
}))
vi.mock('./structured-agent-session-warm-snapshot', async (importOriginal) => {
  const actual = await importOriginal<typeof WarmSnapshotModule>()
  return {
    ...actual,
    buildCompactWarmReadSnapshot: (
      ...args: Parameters<typeof actual.buildCompactWarmReadSnapshot>
    ) => {
      host.inCompact += 1
      try {
        return actual.buildCompactWarmReadSnapshot(...args)
      } finally {
        host.inCompact -= 1
      }
    }
  }
})
vi.mock(
  '#shared/agent-session/view/live-read/structured-agent-session-history-retention',
  async (importOriginal) => {
    const actual = await importOriginal<typeof HistoryRetentionModule>()
    return {
      ...actual,
      trimStructuredAgentSessionHistory: (
        ...args: Parameters<typeof actual.trimStructuredAgentSessionHistory>
      ) => {
        if (host.inCompact > 0) {
          host.compactTrials += 1
        }
        return actual.trimStructuredAgentSessionHistory(...args)
      }
    }
  }
)

const makeItems = (n: number, bytes = 24): AgentJournalRenderItem[] =>
  Array.from({ length: n }, (_, i) => ({
    itemId: `item-${i + 1}`,
    revision: 1,
    sequence: i + 1,
    observedAt: i + 1,
    body: {
      kind: 'message',
      role: i % 2 === 0 ? 'user' : 'assistant',
      state: 'completed',
      blocks: [{ type: 'text', text: `${i + 1}:${'a'.repeat(bytes)}` }]
    }
  }))
const shared = { fence: 1, submissions: [], hasOlder: true, working: false }
const makePage = (epoch: string): AgentSessionHistoryPage => {
  const items = makeItems(100)
  const oldest = { epoch, sequence: 1 }
  const newest = { epoch, sequence: 100 }
  return {
    ...shared,
    sessionId: 'chat',
    epoch,
    direction: 'tail',
    items,
    removedItemIds: [],
    window: { oldest, newest, nextCursor: newest },
    liveCursor: newest,
    hasNewer: false
  }
}
const makeSnapshot = (
  items: AgentJournalRenderItem[],
  preserveInitialPage = false,
  legacy = false
): Snap => ({
  state: {
    fence: 1,
    submissions: [],
    hasOlder: true,
    ...(legacy ? {} : { working: false }),
    epoch: 'epoch-1',
    cursor: { epoch: 'epoch-1', sequence: items.at(-1)!.sequence },
    items,
    retainedOwnItemLimit: 300,
    retainedItemCap: 1200,
    status: 'ready'
  },
  loadingOlder: false,
  olderHistoryGeneration: 0,
  initialHistoryAutoLoad: true,
  preserveInitialPage,
  current: true
})

describe('warm snapshot eviction with epoch-matched leftPage own limit', () => {
  beforeEach(() => {
    host.subscribe.mockReset().mockResolvedValue({ unsubscribe: () => {} })
    host.inCompact = 0
    host.compactTrials = 0
  })
  afterEach(() => resetStructuredAgentSessionReadOwnersForTests())

  it('keeps epoch-matched leftPage rows within 512 KiB without flooring at 300, respects minimums, and ignores stale epochs', () => {
    const owner = createReadOwner('local:chat', 'chat', null, makeSnapshot(makeItems(120, 32)))
    const warmLen = (target = owner) => {
      const w = target.createWarmSnapshot?.()
      return [w?.snapshot.state.items.length, (w?.bytes ?? Infinity) <= CAP]
    }
    expect(warmLen()).toEqual([40, true])
    owner.keepPageFrom(1)
    expect(warmLen()).toEqual([120, true])
    owner.keepPageFrom(null)
    expect(warmLen()).toEqual([40, true])

    // 300-row snapshot with 75-row leftPage (195 KiB < 512 KiB) must keep all 75 rows instead of jumping 300 -> 40.
    const tail = createReadOwner(
      'local:chat-300',
      'chat-300',
      null,
      makeSnapshot(makeItems(300, 1_000))
    )
    tail.keepPageFrom(226)
    expect(warmLen(tail)).toEqual([75, true])
    // A shorter leftPage still respects the normal 40-row minimum.
    tail.keepPageFrom(291)
    expect(warmLen(tail)).toEqual([40, true])

    const reset = createReadOwner('local:chat-2', 'chat-2', { kind: 'local' })
    reset.publishCreated(makePage('epoch-1'))
    const stop = reset.activate({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: transport start only reads settings from AppState.
      getState: () => ({ settings: {} }) as AppState,
      subscribeRetryNow: () => () => {},
      showsReplyText: true
    })
    reset.keepPageFrom(1)
    const deliver = host.subscribe.mock.lastCall![2]
    const page = makePage('epoch-2')
    deliver({ type: 'reset', sessionId: 'chat-2', reset: 'epoch_changed', fence: 2, page })
    const stale = reset.createWarmSnapshot?.()?.snapshot.state
    stop()
    expect([stale?.epoch, stale?.items.length]).toEqual(['epoch-2', 40])

    // Bookmark controls keep at least the initial limit (75 modern, 300 legacy) even when leftPage is smaller.
    const modernBookmark = createReadOwner(
      'local:bookmark-modern',
      'bookmark-modern',
      null,
      makeSnapshot(makeItems(120, 24), true)
    )
    modernBookmark.keepPageFrom(110)
    expect(warmLen(modernBookmark)).toEqual([75, true])

    const legacyBookmark = createReadOwner(
      'local:bookmark-legacy',
      'bookmark-legacy',
      null,
      makeSnapshot(makeItems(320, 24), true, true)
    )
    legacyBookmark.keepPageFrom(226)
    expect(warmLen(legacyBookmark)).toEqual([300, true])

    const compact = (n: number, b: number, p: number, keep = false) =>
      buildCompactWarmReadSnapshot(makeSnapshot(makeItems(n, b), keep), CAP, p)!
    const stepped = compact(100, 4_000, 100)
    expect([stepped.snapshot.state.items.length <= 40, stepped.bytes <= CAP]).toEqual([true, true])
    expect(compact(90, 24, 300, true).snapshot.state.items).toHaveLength(90)
  })

  it('evicts 75-row leftPages under 16-owner pressure in 1 compactor trial without fair-share churn while keeping live released retention at 300', () => {
    const trialsPerRelease: number[] = []
    for (let i = 1; i <= 16; i += 1) {
      const key = `local:pressure-${i}`
      const owner = getOrCreateStructuredReadOwner(key, (initial) =>
        createReadOwner(key, `pressure-${i}`, null, initial ?? makeSnapshot(makeItems(300, 500)))
      )
      const release = owner.retain()
      owner.keepPageFrom(226)
      host.compactTrials = 0
      release()
      trialsPerRelease.push(host.compactTrials)
    }
    // Releases 1..6 stay live-released (0 compact trials); releases 7..16 each evict 1 owner in 1 trial (no fairShare).
    expect(trialsPerRelease.slice(0, 6)).toEqual([0, 0, 0, 0, 0, 0])
    expect(trialsPerRelease[14]).toBe(1)
    expect(trialsPerRelease.slice(6)).toEqual(Array(10).fill(1))

    // Evicted warm chats retain all 75 leftPage rows, while live released owners still retain 300 rows.
    const reopenedWarm = getOrCreateStructuredReadOwner('local:pressure-1', (initial) =>
      createReadOwner('local:pressure-1', 'pressure-1', null, initial)
    )
    expect(reopenedWarm.getSnapshot().state.items).toHaveLength(75)
    const liveReleased = getOrCreateStructuredReadOwner('local:pressure-16', (initial) =>
      createReadOwner('local:pressure-16', 'pressure-16', null, initial)
    )
    expect(liveReleased.getSnapshot().state.items).toHaveLength(300)
  })
})
