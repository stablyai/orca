import type { AgentJournalItemIdentity } from '../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/journal-domain-dispatch'
import { applyJournalDomainItem } from '../native-chat/agent-session-journal/journal-domain-item'
import { readJournalDomainOperationWindow } from '../native-chat/agent-session-journal/journal-domain-operation-window'
import { journalCanonicalItemId } from '../native-chat/agent-session-journal/journal-sql-item-reads'
import { JournalSqlScope } from '../native-chat/agent-session-journal/journal-sql-scope'
import type { ResolveDispatchInput } from '../native-chat/agent-session-journal/journal-store-contracts'
import type Database from '../sqlite/sync-database'
import { NOW, target } from './connector-reply-matrix.test-fixture'

// The reply matrix over the journal file itself: provider rows and verdicts written by the journal
// writer, and recovery's reads windowed as the host windows them (start's journalReads).

/** The host's journal reads over the file: the operation window places rows where the writer did. */
export function journalFileReads(db: Database.Database) {
  return {
    operationWindow: async (anchors: Parameters<typeof readJournalDomainOperationWindow>[1]) =>
      readJournalDomainOperationWindow(
        new JournalSqlScope(db, target.sessionId, target.epoch),
        anchors
      ),
    canonicalItemIds: async (ids: readonly string[]) => {
      const canonical = journalCanonicalItemId(db, [target.sessionId, target.epoch])
      return ids.map((itemId) => ({ itemId, canonicalItemId: canonical(itemId) }))
    }
  }
}

function written(db: Database.Database, write: () => unknown): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    write()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** The provider's verdict on a send, as the journal writer records it. */
export function dispatched(db: Database.Database, input: ResolveDispatchInput): void {
  written(db, () => applyJournalDomainDispatch(db, target, { kind: 'dispatch', input }, NOW))
}

/** A provider row (a turn, its words, its tools), as the journal writer records it; its key. */
export function recorded(
  db: Database.Database,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  turnItemId?: string
): string {
  written(db, () =>
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity,
        body,
        options: {
          fence: 1,
          turnScope: turnItemId ? { kind: 'turn', turnItemId } : { kind: 'thread' }
        }
      },
      NOW
    )
  )
  return agentJournalItemKey(identity)
}
