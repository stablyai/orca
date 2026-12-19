import type Database from '../../sqlite/sync-database'
import type {
  AgentJournalCursor,
  AgentJournalItemIdentity
} from '../../../shared/agent-session/journal/agent-session-journal-identity'

import type {
  AgentJournalMessageItem,
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalAcceptanceReceipt
} from '../../../shared/agent-session/journal/agent-session-journal-types'

import type { JournalItemAppendOptions } from './journal-store-contracts'
import { assertJournalFence } from './writing/journal-write-guards'

import type { QueuedMessageRow } from './queued-messages/queued-message-table'

import type { JournalSqlAcceptedInputs } from './journal-sql-accepted-inputs'

type JournalDomainItemFields = {
  identity: AgentJournalItemIdentity
  options: JournalItemAppendOptions
  scopeItemIds?: readonly string[]
}

export type JournalDomainItemWrite = JournalDomainItemFields &
  (
    | { kind: 'item'; body: AgentJournalItemBody }
    | {
        kind: 'text-snapshot'
        body: AgentJournalMessageItem
        /** The stream's last save: written whole, folding any appended tail. */
        final?: true
      }
  )

export type JournalDomainItemCommit = {
  cursor: AgentJournalCursor
  publicCursor?: AgentJournalCursor
  outcome:
    | { kind: 'committed'; wrote: boolean }
    | { kind: 'dropped'; reason: 'turn-settled'; turnItemId: string }
  items: AgentJournalRenderItem[]
  insertedItemIds?: string[]
  receipts: AgentJournalAcceptanceReceipt[]
  cards: QueuedMessageRow[]
  inputChanged: boolean
  acceptedInputs?: JournalSqlAcceptedInputs
  editDeadline?: number | null
}

/** Runs only on the owning writer connection, inside its command SAVEPOINT. */
export function assertJournalDomainItemAuthority(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  fence: number
) {
  if (!db.isTransaction) {
    throw new Error('journal message requires its writer transaction')
  }
  const head = db
    .prepare(`SELECT last_sequence, highest_fence, context_boundary FROM journal_chat_state
    WHERE session_id=? AND epoch=?`)
    .get(target.sessionId, target.epoch)
  if (!head) {
    throw new Error('journal message targets a retired chat epoch')
  }
  assertJournalFence(fence, Number(head.highest_fence))
  return head
}
