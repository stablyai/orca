// Catches warm-snapshot eviction truncating a kept leftPage down to 40 rows (forcing a short tail on reopen).
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentSessionHistoryPage } from '#shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { createReadOwner } from './structured-agent-session-read-owner-create'
import { resetStructuredAgentSessionReadOwnersForTests } from './structured-agent-session-read-owner-registry'
import {
  buildCompactWarmReadSnapshot,
  MAX_WARM_SNAPSHOT_ENTRY_BYTES
} from './structured-agent-session-warm-snapshot'
import type { StructuredAgentSessionReadSnapshot } from './structured-agent-session-read-owner-contract'
import type { AppState } from '@/store/types'

function makeItems(count: number, textBytes = 24): AgentJournalRenderItem[] {
  const text = 'a'.repeat(textBytes)
  return Array.from({ length: count }, (_, index) => ({
    itemId: `item-${index + 1}`,
    revision: 1,
    sequence: index + 1,
    observedAt: index + 1,
    body: {
      kind: 'message',
      role: index % 2 === 0 ? 'user' : 'assistant',
      state: 'completed',
      blocks: [{ type: 'text', text: `${index + 1}:${text}` }]
    }
  }))
}

function makePage(items: AgentJournalRenderItem[], epoch = 'epoch-1'): AgentSessionHistoryPage {
  const first = items[0]!.sequence
  const last = items.at(-1)!.sequence
  return {
    sessionId: 'chat',
    epoch,
    fence: 1,
    direction: 'tail',
    items,
    removedItemIds: [],
    submissions: [],
    window: {
      oldest: { epoch, sequence: first },
      newest: { epoch, sequence: last },
      nextCursor: { epoch, sequence: last }
    },
    liveCursor: { epoch, sequence: last },
    hasOlder: true,
    hasNewer: false,
    working: false
  }
}

describe('warm snapshot eviction with leftPage releasedOwnLimit', () => {
  afterEach(() => {
    resetStructuredAgentSessionReadOwnersForTests()
  })

  it('keeps epoch-matched leftPage rows within 512 KiB instead of truncating to 40, and ignores stale epochs', () => {
    const items = makeItems(120, 32)
    const owner = createReadOwner('local:chat', 'chat', null, {
      state: {
        epoch: 'epoch-1',
        cursor: { epoch: 'epoch-1', sequence: 120 },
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
      current: true
    })

    // Without leftPage, eviction uses the default 40-row tier.
    const defaultWarm = owner.createWarmSnapshot?.()
    expect(defaultWarm).not.toBeNull()
    expect(defaultWarm!.snapshot.state.items).toHaveLength(40)
    expect(defaultWarm!.bytes).toBeLessThanOrEqual(MAX_WARM_SNAPSHOT_ENTRY_BYTES)

    // With epoch-matched leftPage from sequence 1, eviction tries releasedOwnLimit() first and keeps all 120 rows.
    owner.keepPageFrom(1)
    const keptWarm = owner.createWarmSnapshot?.()
    expect(keptWarm).not.toBeNull()
    expect(keptWarm!.snapshot.state.items).toHaveLength(120)
    expect(keptWarm!.bytes).toBeLessThanOrEqual(MAX_WARM_SNAPSHOT_ENTRY_BYTES)

    // Clearing leftPage restores default tier sizing.
    owner.keepPageFrom(null)
    const clearedWarm = owner.createWarmSnapshot?.()
    expect(clearedWarm!.snapshot.state.items).toHaveLength(40)

    // Epoch-mismatched leftPage is ignored on eviction.
    const resetOwner = createReadOwner('local:chat-2', 'chat-2', null)
    resetOwner.publishCreated(makePage(makeItems(100, 24), 'epoch-1'))
    const stop = resetOwner.activate({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: transport start only reads settings from AppState.
      getState: () => ({ settings: {} }) as AppState,
      subscribeRetryNow: () => () => {},
      showsReplyText: true
    })
    resetOwner.keepPageFrom(1)
    stop()
    // Simulate a different epoch snapshot passed directly to buildCompactWarmReadSnapshot without preferredOwnLimit.
    const staleSnap: StructuredAgentSessionReadSnapshot = {
      ...resetOwner.getSnapshot(),
      state: { ...resetOwner.getSnapshot().state, epoch: 'epoch-2' }
    }
    const staleWarm = buildCompactWarmReadSnapshot(staleSnap)
    expect(staleWarm!.snapshot.state.items).toHaveLength(40)
  })

  it('steps down from oversized preferredOwnLimit to existing tiers and preserves bookmark minimums', () => {
    // 100 items × 4 KiB UTF-16 (~800 KiB > 512 KiB): preferredOwnLimit=100 exceeds 512 KiB and steps down to 40.
    const heavyItems = makeItems(100, 4_000)
    const baseSnapshot: StructuredAgentSessionReadSnapshot = {
      state: {
        epoch: 'epoch-1',
        cursor: { epoch: 'epoch-1', sequence: 100 },
        fence: 1,
        items: heavyItems,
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
      current: true
    }

    const steppedDown = buildCompactWarmReadSnapshot(
      baseSnapshot,
      MAX_WARM_SNAPSHOT_ENTRY_BYTES,
      100
    )
    expect(steppedDown).not.toBeNull()
    expect(steppedDown!.snapshot.state.items.length).toBeLessThanOrEqual(40)
    expect(steppedDown!.bytes).toBeLessThanOrEqual(MAX_WARM_SNAPSHOT_ENTRY_BYTES)

    // Bookmark minimum (preserveInitialPage=true): keeps 120-row preferredOwnLimit when it fits,
    // and never rejects valid 90-row history against preferredOwnLimit=300 (only against initialLimit=75).
    const bookmarkSnap: StructuredAgentSessionReadSnapshot = {
      ...baseSnapshot,
      preserveInitialPage: true,
      state: { ...baseSnapshot.state, items: makeItems(90, 24) }
    }
    const bookmarkWarm = buildCompactWarmReadSnapshot(
      bookmarkSnap,
      MAX_WARM_SNAPSHOT_ENTRY_BYTES,
      300
    )
    expect(bookmarkWarm).not.toBeNull()
    expect(bookmarkWarm!.snapshot.state.items).toHaveLength(90)
  })
})
