// Record-owned provider-switch divider projection and subscriber view diffing.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem,
  type AgentJournalSnapshot
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { compareAgentJournalItems } from '../../../../shared/agent-session/journal/agent-session-journal-position'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
  type AgentSessionProviderSwitchDivider
} from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { defaultAgentChatLabel } from '../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import type { HistoryReader } from '../publication/history/agent-session-history-page-bounds'

/** Above every real item/fork-marker index at `anchorSequence`, before `anchorSequence + 1`. */
const SWITCH_DIVIDER_SEQUENCE_INDEX_BASE = 1_000

type SwitchDividersReader = () => readonly AgentSessionProviderSwitchDivider[] | undefined
const journalSwitchDividers = new WeakMap<object, SwitchDividersReader>()

/** Bind an open journal to its record-owned switch dividers; WeakMap releases on close. */
export function registerJournalSwitchDividers(journal: object, read: SwitchDividersReader): void {
  journalSwitchDividers.set(journal, read)
}

export function readJournalSwitchDividers(
  journal: object
): readonly AgentSessionProviderSwitchDivider[] | undefined {
  const dividers = journalSwitchDividers.get(journal)?.()
  return dividers && dividers.length > 0 ? dividers : undefined
}

/** Materialize a record-owned switch divider into a render item without writing to the journal. */
export function providerSwitchDividerItem(
  divider: AgentSessionProviderSwitchDivider,
  ordinal = 0
): AgentJournalRenderItem {
  return {
    itemId: agentJournalItemKey({ provider: 'orca', clientMessageId: divider.id }),
    sequence: divider.anchorSequence,
    sequenceIndex: SWITCH_DIVIDER_SEQUENCE_INDEX_BASE + ordinal,
    revision: 0,
    observedAt: divider.observedAt,
    turnScope: AGENT_JOURNAL_THREAD_SCOPE,
    body: {
      kind: 'status',
      presentation: AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
      text: `Switched from ${defaultAgentChatLabel(divider.fromAgent)} to ${defaultAgentChatLabel(divider.toAgent)}`,
      harnessSwitch: {
        fromAgent: divider.fromAgent,
        toAgent: divider.toAgent,
        ...(divider.toModel ? { toModel: divider.toModel } : {})
      }
    }
  }
}

/** Project record-owned switch dividers into a rendered snapshot without writing journal rows. */
export function projectProviderSwitchDividers(
  snapshot: AgentJournalSnapshot,
  dividers: readonly AgentSessionProviderSwitchDivider[] | undefined,
  bounds?: { minSequence: number; maxSequenceExclusive: number }
): AgentJournalSnapshot {
  if (!dividers || dividers.length === 0) {
    return snapshot
  }
  const minSeq = bounds?.minSequence ?? 0
  const maxSeqExclusive = bounds?.maxSequenceExclusive ?? Number.POSITIVE_INFINITY
  const existingIds = new Set(snapshot.items.map((item) => item.itemId))
  const added = dividers.flatMap((divider, index) => {
    if (
      divider.epoch !== snapshot.cursor.epoch ||
      divider.anchorSequence < minSeq ||
      divider.anchorSequence >= maxSeqExclusive
    ) {
      return []
    }
    const item = providerSwitchDividerItem(divider, index)
    return existingIds.has(item.itemId) ? [] : [item]
  })
  if (added.length === 0) {
    return snapshot
  }
  return {
    ...snapshot,
    items: [...snapshot.items, ...added].sort(compareAgentJournalItems)
  }
}

/** Tracks each subscriber's last-seen switch dividers so live batches emit only changes. */
export class SwitchDividerTracker {
  private readonly views = new WeakMap<object, Map<string, string>>()

  record(subscriber: object, journal: object, epoch: string): void {
    const dividers = readJournalSwitchDividers(journal)
    if (!dividers) {
      this.views.delete(subscriber)
      return
    }
    const view = new Map<string, string>()
    for (const [index, divider] of dividers.entries()) {
      if (divider.epoch === epoch) {
        const item = providerSwitchDividerItem(divider, index)
        view.set(item.itemId, JSON.stringify(item))
      }
    }
    if (view.size > 0) {
      this.views.set(subscriber, view)
    } else {
      this.views.delete(subscriber)
    }
  }

  diff(
    subscriber: object,
    journal: object,
    epoch: string,
    reader: HistoryReader
  ): { items: AgentJournalRenderItem[]; removedItemIds: string[] } | null {
    const dividers = readJournalSwitchDividers(journal)
    const previous = this.views.get(subscriber)
    if (!dividers && !previous) {
      return null
    }
    const next = new Map<string, string>()
    const items: AgentJournalRenderItem[] = []
    for (const [index, divider] of (dividers ?? []).entries()) {
      if (divider.epoch !== epoch) {
        continue
      }
      const item = providerSwitchDividerItem(divider, index)
      const encoded = JSON.stringify(item)
      next.set(item.itemId, encoded)
      if (previous?.get(item.itemId) !== encoded) {
        items.push(reader.form(item).item)
      }
    }
    const removedItemIds: string[] = []
    if (previous) {
      for (const itemId of previous.keys()) {
        if (!next.has(itemId)) {
          removedItemIds.push(itemId)
        }
      }
    }
    if (next.size > 0) {
      this.views.set(subscriber, next)
    } else {
      this.views.delete(subscriber)
    }
    return items.length > 0 || removedItemIds.length > 0 ? { items, removedItemIds } : null
  }
}
