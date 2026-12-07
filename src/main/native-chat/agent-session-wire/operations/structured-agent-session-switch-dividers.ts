// Pending record-owned provider-switch divider projection and subscriber view diffing.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem,
  type AgentJournalSnapshot
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  compareAgentJournalItems,
  SWITCH_DIVIDER_SEQUENCE_INDEX
} from '../../../../shared/agent-session/journal/agent-session-journal-position'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
  type AgentSessionProviderHandoff
} from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { defaultAgentChatLabel } from '../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import { emptyAgentSessionBatch } from '../publication/subscribers/agent-session-empty-batch'
import type { SubscriberDeliveryPort } from '../publication/subscribers/agent-session-subscriber-catch-up'
import type { Subscriber } from '../publication/subscribers/agent-session-subscribe-input'
import { subscriberHistoryReader } from '../publication/history/agent-session-bounded-frames'

const MAX_RETRACTED_IDS = 16
type PendingHandoffReader = () => AgentSessionProviderHandoff | undefined
const journalPendingHandoffs = new WeakMap<object, PendingHandoffReader>()

/** Bind an open journal to its record-owned pending switch handoff; WeakMap releases on close. */
export const registerJournalSwitchDividers = (j: object, read: PendingHandoffReader): void => {
  journalPendingHandoffs.set(j, read)
}

export const readJournalPendingSwitchHandoff = (
  j: object
): AgentSessionProviderHandoff | undefined => {
  const handoff = journalPendingHandoffs.get(j)?.()
  return handoff?.dividerItemId ? handoff : undefined
}

export function pendingSwitchDividerItem(
  h: AgentSessionProviderHandoff,
  fallbackSequence = 0
): AgentJournalRenderItem | null {
  if (!h.dividerItemId) {
    return null
  }
  const anchorSequence = h.dividerAnchorSequence ?? fallbackSequence
  return {
    itemId: agentJournalItemKey({ provider: 'orca', clientMessageId: h.dividerItemId }),
    sequence: anchorSequence,
    sequenceIndex: SWITCH_DIVIDER_SEQUENCE_INDEX,
    revision: 0,
    observedAt: h.switchedAt,
    turnScope: AGENT_JOURNAL_THREAD_SCOPE,
    body: {
      kind: 'status',
      presentation: AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION,
      text: `Switched from ${defaultAgentChatLabel(h.fromProvider)} to ${defaultAgentChatLabel(h.toProvider)}`,
      harnessSwitch: {
        fromAgent: h.fromProvider,
        toAgent: h.toProvider,
        ...(h.dividerToModel ? { toModel: h.dividerToModel } : {}),
        anchorSequence
      }
    }
  }
}

/** Project the single pending unaccepted switch divider into a rendered snapshot. */
export function projectProviderSwitchDividers(
  snapshot: AgentJournalSnapshot,
  handoff: AgentSessionProviderHandoff | undefined,
  bounds?: { minSequence: number; maxSequenceExclusive: number }
): AgentJournalSnapshot {
  if (
    !handoff?.dividerItemId ||
    (handoff.dividerEpoch !== undefined && handoff.dividerEpoch !== snapshot.cursor.epoch)
  ) {
    return snapshot
  }
  const anchor = handoff.dividerAnchorSequence ?? snapshot.cursor.sequence
  const minSeq = bounds?.minSequence ?? 0
  const maxSeq = bounds?.maxSequenceExclusive ?? Number.POSITIVE_INFINITY
  if (anchor > snapshot.cursor.sequence || anchor < minSeq || anchor >= maxSeq) {
    return snapshot
  }
  const item = pendingSwitchDividerItem(handoff, anchor)
  if (!item || snapshot.items.some((existing) => existing.itemId === item.itemId)) {
    return snapshot
  }
  return { ...snapshot, items: [...snapshot.items, item].sort(compareAgentJournalItems) }
}

/** Tracks each subscriber's last-seen pending switch divider and recently retracted ids. */
export class SwitchDividerTracker {
  private readonly views = new WeakMap<object, { itemId: string; encoded: string }>()
  private readonly retracted = new Map<string, Set<string>>()

  constructor(
    private readonly deliveryPort: () => SubscriberDeliveryPort,
    private readonly subscribers: (id: string) => Subscriber[],
    private readonly now: () => number,
    private readonly isActive: (s: Subscriber) => boolean,
    private readonly enqueue: (s: Subscriber, deliver: () => Promise<unknown>) => void
  ) {}

  publish(sessionId: string, journal: SqlAgentSessionJournal, retractedId?: string): void {
    if (retractedId) {
      const ids = this.retracted.get(sessionId) ?? new Set<string>()
      ids.delete(retractedId)
      ids.add(retractedId)
      while (ids.size > MAX_RETRACTED_IDS) {
        ids.delete(ids.values().next().value!)
      }
      this.retracted.set(sessionId, ids)
    }
    for (const s of this.subscribers(sessionId)) {
      this.enqueue(s, () => this.refreshSubscriber(s, journal, Boolean(retractedId)))
    }
  }

  dropSession = (sessionId: string): void => {
    this.retracted.delete(sessionId)
  }

  record(subscriber: object, journal: object, epoch: string): void {
    const item = this.currentItem(journal, epoch)
    if (item) {
      this.views.set(subscriber, { itemId: item.itemId, encoded: JSON.stringify(item) })
    } else {
      this.views.delete(subscriber)
    }
  }

  async refreshSubscriber(s: Subscriber, journal: SqlAgentSessionJournal, withRetracted = false) {
    if (!this.isActive(s)) {
      return
    }
    const item = this.currentItem(journal, journal.cursor().epoch)
    const prev = this.views.get(s)
    const items: AgentJournalRenderItem[] = []
    const removed = new Set<string>()
    if (item) {
      const encoded = JSON.stringify(item)
      if (!prev || prev.itemId !== item.itemId || prev.encoded !== encoded) {
        items.push(subscriberHistoryReader(s).form(item).item)
      }
      this.views.set(s, { itemId: item.itemId, encoded })
    } else {
      this.views.delete(s)
    }
    if (withRetracted) {
      for (const id of this.retracted.get(s.sessionId) ?? []) {
        if (id !== item?.itemId) {
          removed.add(id)
        }
      }
    }
    if (items.length === 0 && removed.size === 0) {
      return
    }
    const batch = { ...emptyAgentSessionBatch(s.cursor), items, removedItemIds: [...removed] }
    await this.deliveryPort().emit(
      s,
      { type: 'batch', sessionId: s.sessionId, batch, fence: s.fence, hostNow: this.now() },
      { journal }
    )
  }

  private currentItem(journal: object, epoch: string): AgentJournalRenderItem | null {
    const h = readJournalPendingSwitchHandoff(journal)
    return h && (h.dividerEpoch === undefined || h.dividerEpoch === epoch)
      ? pendingSwitchDividerItem(h)
      : null
  }
}
