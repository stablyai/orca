import type Database from '../../sqlite/sync-database'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalWriterCommand } from './journal-writer-command'
import { applyJournalDomainItem, assertJournalDomainItemAuthority } from './journal-domain-item'
import { journalContextEpoch } from './context-epochs/journal-context-epoch'
import { finishJournalSqlCommand } from './journal-sql-command-result'

/** Claims and the current item share the owning command's transaction and acknowledgement. */
export function applyJournalSqlItemCommand(
  db: Database.Database,
  stateDirectory: string,
  command: JournalWriterCommand & {
    operation: Extract<JournalWriterCommand['operation'], { kind: 'item' | 'item-claiming' }>
  },
  savedAt: number
) {
  const { operation, target } = command
  const itemId = agentJournalItemKey(operation.identity)
  if (operation.kind === 'item-claiming' && operation.stagedAttachment) {
    const expected = operation.stagedAttachment
    const head = assertJournalDomainItemAuthority(db, target, operation.options.fence)
    const epoch = journalContextEpoch(target.epoch, Number(head.context_boundary))
    const row = db
      .prepare(`SELECT revision FROM journal_items
        WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0`)
      .get(target.sessionId, target.epoch, itemId)
    if (expected.epoch !== epoch || expected.revision !== row?.revision) {
      throw new Error('The reply changed before its attachment was saved')
    }
  }
  const result = applyJournalDomainItem(
    db,
    target,
    { ...operation, kind: 'item' },
    savedAt,
    command.facts?.stopSettle
  )
  const written = result.items.find((item) => item.itemId === itemId) ?? result.items[0]
  const commit = finishJournalSqlCommand(
    db,
    stateDirectory,
    command,
    result,
    written ? { cursor: result.cursor, itemId: written.itemId, revision: written.revision } : null,
    result.outcome.kind === 'committed' && result.outcome.wrote
      ? [{ kind: 'item', epoch: target.epoch, seq: result.cursor.sequence }]
      : [],
    result.items.map((item) => item.itemId)
  )
  return commit
}
