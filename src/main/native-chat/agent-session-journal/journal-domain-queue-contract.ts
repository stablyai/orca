import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { QueuedMessageRow } from './queued-messages/queued-message-table'
import type {
  AgentSessionQueuedMessageMoveResult,
  AgentSessionQueuedMessageUpdateResult
} from '../../../shared/agent-session/requests/agent-session-queued-message-wire'

export type JournalDomainQueueResult =
  | { kind: 'queue-insert'; card: QueuedMessageRow }
  | { kind: 'queue-update'; update: AgentSessionQueuedMessageUpdateResult }
  | { kind: 'queue-hold' }
  | { kind: 'queue-return' }
  | { kind: 'queue-withdraw'; cards: QueuedMessageRow[] }
  | { kind: 'queue-move'; move: AgentSessionQueuedMessageMoveResult }
  | { kind: 'queue-steer'; card: QueuedMessageRow | null }
  | { kind: 'queue-unsteer' }

export type JournalDomainQueuePlacement = { messageId: string; position: number }

export type JournalDomainQueueCommit = {
  cursor: AgentJournalCursor
  result: JournalDomainQueueResult
  cards: QueuedMessageRow[]
  insertedCardIds: string[]
  /** A move changes only these positions; card content stays as last published. */
  placements: JournalDomainQueuePlacement[]
  inputChanged: boolean
  /** Present only when this command retired edit leases. */
  editDeadline?: number | null
  /** Uploads this card now references; the host releases their goal inverse after COMMIT. */
  referencedUploads?: string[]
}
