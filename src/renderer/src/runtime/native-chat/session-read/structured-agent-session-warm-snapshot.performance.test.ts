// Guards PR #98584: warm-snapshot eviction with a 75-row leftPage must finish in 1 compactor trial without fair-share churn.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type * as HistoryRetentionModule from '#shared/agent-session/view/live-read/structured-agent-session-history-retention'
import type * as WarmSnapshotModule from './structured-agent-session-warm-snapshot'
import { createReadOwner } from './structured-agent-session-read-owner-create'
import {
  getOrCreateStructuredReadOwner,
  resetStructuredAgentSessionReadOwnersForTests
} from './structured-agent-session-read-owner-registry'
import type { StructuredAgentSessionReadSnapshot as Snap } from './structured-agent-session-read-owner-contract'

const host = vi.hoisted(() => ({
  inCompact: 0,
  compactTrials: 0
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

const makeSnapshot = (items: AgentJournalRenderItem[]): Snap => ({
  state: {
    fence: 1,
    submissions: [],
    hasOlder: true,
    working: false,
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
  preserveInitialPage: false,
  current: true
})

describe('warm snapshot compactor trial budget under eviction pressure', () => {
  beforeEach(() => {
    host.inCompact = 0
    host.compactTrials = 0
  })
  afterEach(() => resetStructuredAgentSessionReadOwnersForTests())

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
