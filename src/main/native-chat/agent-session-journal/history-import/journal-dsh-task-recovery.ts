import { trackDshTasks } from '#shared/agent-session/journal/agent-session-journal-dsh-results'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type Database from '../../../sqlite/sync-database'
import { readJournalDomainContextHead } from '../context-epochs/journal-domain-context-replacement'
import { usableJournalHistoryOrigin } from '../context-epochs/journal-history-origin'
import {
  applyJournalDomainLifecycle,
  hasJournalDomainSettlement,
  recordSettlement
} from '../item-lifecycle/journal-domain-lifecycle'
import { readJournalStoredItem } from '../items/journal-stored-output-rows'
import type { JournalLifecycleMutationInput } from '../writing/journal-lifecycle-mutation'

/** Earlier imports marked every tool call completed, even when the result was missing or failed. */
export function recoverImportedDshTasks(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  savedAt: number
): void {
  const head = readJournalDomainContextHead(db, target)
  const origin = usableJournalHistoryOrigin(head.historyOrigin)
  if (
    origin?.kind !== 'legacy_import' ||
    origin.providerHandle.kind !== 'opaque' ||
    origin.providerHandle.agent !== 'dsh'
  ) {
    return
  }
  const settlementId = `dsh-import-tasks:${head.contextBoundary}`
  if (hasJournalDomainSettlement(db, target, settlementId)) {
    return
  }
  const prefix = [target.sessionId, target.epoch] as const
  // Use the complete retained import. Live ACP calls have an owner and can legitimately lack a result.
  const rows = db
    .prepare(`SELECT payload_json FROM journal_items INDEXED BY journal_items_root_position
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND owner_fence=0 AND execution_owner IS NULL
      AND item_id GLOB 'legacy:dsh:*' AND (kind='tool-call' OR message_role='tool')
    ORDER BY sequence,sequence_index,ordinal`)
    .iterate(...prefix)
  const mutations: JournalLifecycleMutationInput[] = []
  const tracker = trackDshTasks<AgentJournalRenderItem>((item, body) => {
    if (item.body.kind === 'tool-call' && item.body.state === 'completed') {
      mutations.push({
        kind: 'item',
        itemId: item.itemId,
        body,
        observedAt: item.observedAt,
        turnScope: item.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE
      })
    }
  })
  let index = 0
  for (const row of rows) {
    tracker.observe(readJournalStoredItem(db, prefix, row.payload_json), index++)
  }
  tracker.finish(true)
  if (!mutations.length) {
    recordSettlement(db, target, settlementId)
    return
  }
  applyJournalDomainLifecycle(
    db,
    target,
    { settlementId, fence: head.highestFence, recovered: true, preserveActivity: true, mutations },
    savedAt
  )
}
