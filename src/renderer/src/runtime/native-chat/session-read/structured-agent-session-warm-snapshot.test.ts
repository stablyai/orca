// Catches warm-snapshot eviction truncating a kept leftPage down to 40 rows (forcing a short tail on reopen).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionHistoryPage,
  AgentSessionSubscribeEvent
} from '#shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { createReadOwner } from './structured-agent-session-read-owner-create'
import { resetStructuredAgentSessionReadOwnersForTests } from './structured-agent-session-read-owner-registry'
import {
  buildCompactWarmReadSnapshot,
  MAX_WARM_SNAPSHOT_ENTRY_BYTES as CAP
} from './structured-agent-session-warm-snapshot'
import type { StructuredAgentSessionReadSnapshot as Snap } from './structured-agent-session-read-owner-contract'
import type { AppState } from '@/store/types'

type Deliver = (event: AgentSessionSubscribeEvent) => void
const host = vi.hoisted(() => ({
  subscribe: vi.fn<(t: unknown, s: string, d: Deliver) => Promise<{ unsubscribe: () => void }>>()
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSession: (t: unknown, s: string, d: Deliver) => host.subscribe(t, s, d)
}))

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
const makeSnapshot = (items: AgentJournalRenderItem[], preserveInitialPage = false): Snap => ({
  state: {
    ...shared,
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

describe('warm snapshot eviction with leftPage releasedOwnLimit', () => {
  beforeEach(() => host.subscribe.mockReset().mockResolvedValue({ unsubscribe: () => {} }))
  afterEach(() => resetStructuredAgentSessionReadOwnersForTests())

  it('keeps epoch-matched leftPage rows within 512 KiB, ignores stale epochs, and steps down/preserves bookmarks', () => {
    const owner = createReadOwner('local:chat', 'chat', null, makeSnapshot(makeItems(120, 32)))
    const warmLen = () => {
      const w = owner.createWarmSnapshot?.()
      return [w?.snapshot.state.items.length, (w?.bytes ?? Infinity) <= CAP]
    }
    expect(warmLen()).toEqual([40, true])
    owner.keepPageFrom(1)
    expect(warmLen()).toEqual([120, true])
    owner.keepPageFrom(null)
    expect(warmLen()).toEqual([40, true])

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

    const compact = (n: number, b: number, p: number, keep = false) =>
      buildCompactWarmReadSnapshot(makeSnapshot(makeItems(n, b), keep), CAP, p)!
    const stepped = compact(100, 4_000, 100)
    expect([stepped.snapshot.state.items.length <= 40, stepped.bytes <= CAP]).toEqual([true, true])
    expect(compact(90, 24, 300, true).snapshot.state.items).toHaveLength(90)
  })
})
