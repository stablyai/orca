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
  MAX_WARM_SNAPSHOT_ENTRY_BYTES
} from './structured-agent-session-warm-snapshot'
import type { StructuredAgentSessionReadSnapshot } from './structured-agent-session-read-owner-contract'
import type { AppState } from '@/store/types'

type Deliver = (event: AgentSessionSubscribeEvent) => void
const host = vi.hoisted(() => ({
  subscribe: vi.fn<(t: unknown, s: string, d: Deliver) => Promise<{ unsubscribe: () => void }>>()
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSession: (t: unknown, s: string, d: Deliver) => host.subscribe(t, s, d)
}))

const makeItems = (count: number, textBytes = 24): AgentJournalRenderItem[] => {
  const text = 'a'.repeat(textBytes)
  return Array.from({ length: count }, (_, i) => ({
    itemId: `item-${i + 1}`,
    revision: 1,
    sequence: i + 1,
    observedAt: i + 1,
    body: {
      kind: 'message',
      role: i % 2 === 0 ? 'user' : 'assistant',
      state: 'completed',
      blocks: [{ type: 'text', text: `${i + 1}:${text}` }]
    }
  }))
}

const makePage = (items: AgentJournalRenderItem[], epoch = 'epoch-1'): AgentSessionHistoryPage => {
  const [oldest, newest] = [
    { epoch, sequence: items[0]!.sequence },
    { epoch, sequence: items.at(-1)!.sequence }
  ]
  return {
    sessionId: 'chat',
    epoch,
    fence: 1,
    direction: 'tail',
    items,
    removedItemIds: [],
    submissions: [],
    window: { oldest, newest, nextCursor: newest },
    liveCursor: newest,
    hasOlder: true,
    hasNewer: false,
    working: false
  }
}

const makeSnapshot = (
  items: AgentJournalRenderItem[],
  preserveInitialPage = false
): StructuredAgentSessionReadSnapshot => ({
  state: {
    epoch: 'epoch-1',
    cursor: { epoch: 'epoch-1', sequence: items.at(-1)!.sequence },
    fence: 1,
    items,
    submissions: [],
    retainedOwnItemLimit: 300,
    retainedItemCap: 1200,
    hasOlder: true,
    status: 'ready',
    working: false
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

  it('keeps epoch-matched leftPage rows within 512 KiB instead of truncating to 40, and ignores stale epochs', () => {
    const owner = createReadOwner('local:chat', 'chat', null, makeSnapshot(makeItems(120, 32)))
    const checkWarm = (count: number) => {
      const warm = owner.createWarmSnapshot?.()
      expect(warm!.snapshot.state.items).toHaveLength(count)
      expect(warm!.bytes).toBeLessThanOrEqual(MAX_WARM_SNAPSHOT_ENTRY_BYTES)
    }
    checkWarm(40)
    owner.keepPageFrom(1)
    checkWarm(120)
    owner.keepPageFrom(null)
    checkWarm(40)

    const resetOwner = createReadOwner('local:chat-2', 'chat-2', { kind: 'local' })
    resetOwner.publishCreated(makePage(makeItems(100, 24), 'epoch-1'))
    const stop = resetOwner.activate({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: transport start only reads settings from AppState.
      getState: () => ({ settings: {} }) as AppState,
      subscribeRetryNow: () => () => {},
      showsReplyText: true
    })
    resetOwner.keepPageFrom(1)
    host.subscribe.mock.lastCall![2]({
      type: 'reset',
      sessionId: 'chat-2',
      reset: 'epoch_changed',
      fence: 2,
      page: makePage(makeItems(100, 24), 'epoch-2')
    })
    const staleWarm = resetOwner.createWarmSnapshot?.()
    stop()
    expect([staleWarm!.snapshot.state.epoch, staleWarm!.snapshot.state.items.length]).toEqual([
      'epoch-2',
      40
    ])
  })

  it('steps down from oversized preferredOwnLimit to existing tiers and preserves bookmark minimums', () => {
    const stepped = buildCompactWarmReadSnapshot(
      makeSnapshot(makeItems(100, 4_000)),
      MAX_WARM_SNAPSHOT_ENTRY_BYTES,
      100
    )!
    expect(stepped.snapshot.state.items.length).toBeLessThanOrEqual(40)
    expect(stepped.bytes).toBeLessThanOrEqual(MAX_WARM_SNAPSHOT_ENTRY_BYTES)
    expect(
      buildCompactWarmReadSnapshot(
        makeSnapshot(makeItems(90, 24), true),
        MAX_WARM_SNAPSHOT_ENTRY_BYTES,
        300
      )!.snapshot.state.items
    ).toHaveLength(90)
  })
})
