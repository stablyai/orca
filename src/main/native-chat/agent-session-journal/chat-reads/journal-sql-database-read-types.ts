import type { JournalConnectorDeliveryCheck } from '../connector-replies/journal-connector-replies-read'
import type { PRWatchRead, PRWatchReadValues } from '../../../github/pr-watch/pr-watch-storage'
import type {
  RewindCheckpointRead,
  RewindCheckpointReadResult
} from '../../checkpoints/rewind-checkpoint-sqlite'
import type { LoadedAgentSessionStoreState } from '../../../runtime/agent-session/records/agent-session-store-state'
import type { StoredAgentSessionBackground } from '../../../runtime/agent-session/records/agent-session-tab-table'
import type { readCommandReceipt } from '../writing/command-receipt-table'
import type { CommandReceiptScope } from '../writing/command-receipt-schema'
import type { AutomationQueuedCard, AutomationQueuedPrompts } from './journal-message-chats'
import type { JournalRunOnlyChat } from './journal-sql-run-only-chats'
import type { JournalLegacyCompare } from '../database/journal-legacy-compare'
import type { JournalLegacyAbsorbedSource } from '../database/journal-legacy-source-receipt'
import type { DeletedChat } from '../../chat-deletion/deleted-chats'
import type {
  JournalConnectorReplyKey,
  JournalConnectorReplyRow
} from '../../../../shared/agent-session/journal/journal-connector-reply'
import type { JournalStoredOutputPreparedRow } from '../output/journal-stored-output-oversized'
import type {
  BotMemorySources,
  BotMemoryAfter
} from '../../../../shared/bots/turns/bot-memory-source'
import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'

export type JournalSqlStoredRecords = Omit<LoadedAgentSessionStoreState, 'sessionTabs'> & {
  sessionTabs: [tabId: string, sessionId: string][] | null
  backgroundSessions: StoredAgentSessionBackground | null
  hasSavedChats?: boolean
  deletedChats?: DeletedChat[]
}

/** A pending chat; epoch is null once its head is gone, generation settles exactly this entry. */
type JournalRetiredHead = { sessionId: string; epoch: string | null; generation: number }

export type JournalSqlDatabaseRead =
  | { kind: 'turn-overlaps'; chats: { sessionId: string; openedAt: number | null }[] }
  | { kind: 'pr-watch'; operation: PRWatchRead }
  | { kind: 'rewind-checkpoints'; operation: RewindCheckpointRead }
  | { kind: 'records'; unreconciled?: true }
  | { kind: 'receipt'; scope: CommandReceiptScope; operationId: string }
  | { kind: 'epoch'; sessionId: string }
  | { kind: 'sessions'; after: string | null }
  | { kind: 'chat-exists'; sessionId: string }
  | { kind: 'chat-copy-state'; sessionId: string }
  | { kind: 'message-chats'; messageId: string }
  | ({ kind: 'automation-queue-cards' } & AutomationQueuedPrompts)
  | { kind: 'chat-bytes'; sessionIds: readonly string[] }
  | { kind: 'retired-heads'; after: string | null; through: string | null }
  | { kind: 'attachment-claims'; after: number }
  | { kind: 'attachment-sessions'; uploadId: string }
  | { kind: 'session-attachments'; sessionId: string }
  | { kind: 'attachment-sweeps'; after: string | null }
  | { kind: 'legacy-compares'; after: string | null }
  | { kind: 'legacy-absorbed' }
  | { kind: 'forgotten-chats'; after: string | null }
  | { kind: 'deleted-chats' }
  | {
      kind: 'connector-replies'
      sessionId?: string
      keys?: readonly JournalConnectorReplyKey[]
      unfilledOnly?: true
    }
  | { kind: 'connector-replies-owed'; account: string; after: string | null; limit: number }
  | {
      kind: 'connector-reply-unsent'
      sessionId: string
      conversation: { source: string; externalId: string }
      turnStartedAt?: number
      account?: string
      excludeDeliveryIds?: readonly string[]
    }
  | { kind: 'connector-delivery-taken'; delivery: JournalConnectorDeliveryCheck }
  | { kind: 'stored-output-prepare-oversized'; rowid: number }
  | { kind: 'usage-limit-chats'; sessionIds: readonly string[] }
  | { kind: 'running-root-chats'; sessionIds: readonly string[] }
  | { kind: 'run-only-chats'; sessionIds: readonly string[] }
  | { kind: 'async-question-chats'; sessionIds: readonly string[] }
  | { kind: 'context-usage-chats'; sessionIds: readonly string[] }
  | {
      kind: 'turns-ran-since'
      sessionIds: readonly string[]
      openedAt: number | null
      limit?: number
    }
  | {
      kind: 'bot-memory-sources-batch'
      sessions: readonly { sessionId: string; after: BotMemoryAfter }[]
    }

export type JournalSqlDatabaseReadResult =
  | { kind: 'turn-overlaps'; ran: (boolean | null)[] }
  | { kind: 'pr-watch'; value: PRWatchReadValues[PRWatchRead['kind']] }
  | RewindCheckpointReadResult
  | { kind: 'records'; records: JournalSqlStoredRecords }
  | { kind: 'receipt'; receipt: ReturnType<typeof readCommandReceipt> }
  | { kind: 'epoch'; epoch: string | null }
  | { kind: 'sessions'; sessions: { sessionId: string; epoch: string | null }[] }
  | { kind: 'chat-exists'; exists: boolean }
  | { kind: 'chat-copy-state'; state: 'copied' | 'absent' | 'pending' }
  | { kind: 'message-chats'; sessionIds: string[] }
  | { kind: 'automation-queue-cards'; cards: AutomationQueuedCard[] }
  | { kind: 'chat-bytes'; bytes: [string, number][] }
  | { kind: 'legacy-compares'; compares: JournalLegacyCompare[] }
  | ({ kind: 'legacy-absorbed' } & JournalLegacyAbsorbedSource)
  | { kind: 'retired-heads'; heads: JournalRetiredHead[]; through: string | null }
  | {
      kind: 'attachment-claims'
      claims: { rowid: number; uploadId: string; sessionId: string }[]
    }
  | { kind: 'attachment-sweeps'; uploadIds: string[] }
  | { kind: 'attachment-sessions'; sessionIds: string[] }
  | { kind: 'session-attachments'; uploadIds: string[] }
  | { kind: 'forgotten-chats'; sessionIds: string[] }
  | { kind: 'deleted-chats'; chats: DeletedChat[] }
  | { kind: 'connector-replies'; rows: JournalConnectorReplyRow[] }
  | { kind: 'connector-reply-unsent'; unsent: boolean }
  | { kind: 'connector-delivery-taken'; taken: boolean }
  | JournalStoredOutputPreparedRow
  | { kind: 'usage-limit-chats'; sessionIds: string[] | null }
  | { kind: 'running-root-chats'; sessionIds: string[] | null }
  | { kind: 'run-only-chats'; chats: [sessionId: string, chat: JournalRunOnlyChat][] }
  | { kind: 'async-question-chats'; sessionIds: string[] | null }
  | { kind: 'context-usage-chats'; usages: [sessionId: string, usage: AgentSessionContextUsage][] }
  | { kind: 'turns-ran-since'; sessionIds: string[]; unconverted: string[] }
  | { kind: 'bot-memory-sources-batch'; sources: BotMemorySources; unconverted: string[] }
