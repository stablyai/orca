import type {
  AgentJournalCursor,
  AgentJournalItemIdentity
} from '#shared/agent-session/journal/agent-session-journal-identity'

import type {
  AgentJournalMessageItem,
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalAcceptanceReceipt
} from '#shared/agent-session/journal/agent-session-journal-types'

import type { JournalItemAppendOptions } from '../journal-store-contracts'
import type { JournalToolCompletion } from '../writing/journal-writer-changes'

import type { QueuedMessageRow } from '../queued-messages/queued-message-table'

import type { JournalSqlAcceptedInputs } from '../submissions/journal-sql-accepted-inputs'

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
  toolCompletions?: JournalToolCompletion[]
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
