import type Database from '../../../sqlite/sync-database'
import type { JournalWriterCoordinate } from '../journal-writer-effects'
import { parseAgentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalPromptDeliveredInput } from '../journal-store-contracts'
import { applyJournalDomainItem } from '../items/journal-domain-item'
import { journalDomainTimelineReads } from '../chat-reads/journal-domain-timeline-reads'
import {
  journalDomainLifecycleCommit,
  type JournalDomainLifecycleCommit
} from '../item-lifecycle/journal-domain-lifecycle'
import type { JournalStopSettleFact } from '../writing/journal-writer-host-facts'

/** Marks each still-answered question delivered, in its own turn; any other item is left alone. */
export function applyJournalDomainPromptDelivered(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  input: JournalPromptDeliveredInput,
  savedAt: number,
  stopSettle?: JournalStopSettleFact
): JournalDomainLifecycleCommit & { value: null } {
  const commit = journalDomainLifecycleCommit(db, target)
  const coordinates: JournalWriterCoordinate[] = []
  const reads = journalDomainTimelineReads(db, target)
  for (const itemId of input.delivered) {
    const current = reads.item(itemId)
    const identity = parseAgentJournalItemKey(itemId)
    if (
      !identity ||
      current?.body.kind !== 'question' ||
      current.body.resolution.state !== 'resolved' ||
      current.body.resolution.delivered
    ) {
      continue
    }
    const { resolution } = current.body
    const written = applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity,
        body: { ...current.body, resolution: { ...resolution, delivered: true } },
        options: { ...input.options, turnScope: current.turnScope ?? input.options.turnScope }
      },
      savedAt,
      stopSettle
    )
    commit.cursor = written.cursor
    commit.items.push(...written.items)
    coordinates.push({ kind: 'item', epoch: target.epoch, seq: written.cursor.sequence })
  }
  return { ...commit, coordinates, value: null }
}
