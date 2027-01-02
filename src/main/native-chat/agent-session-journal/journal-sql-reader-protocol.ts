import type { HistoryChunk } from './provider-history/journal-provider-history-pages'
import type { JournalConversionStorage } from './conversion/journal-conversion-storage'
import type {
  LegacyProofCursor,
  LegacyProofPage
} from './legacy-retirement/journal-legacy-source-proof'
import type {
  JournalForkPreparationInput,
  JournalForkPreparationResult
} from './forks/journal-fork-preparation'
import type { ReceivedChat } from './forks/chat-move-file-check'
import type { JournalSqlFailure } from './journal-sql-failure'
import type { JournalDomainImportHeader, JournalDomainImportPage } from './journal-domain-import'
import type {
  JournalSqlDatabaseRead,
  JournalSqlDatabaseReadResult
} from './chat-reads/journal-sql-database-read'
import type { JournalSqlPointRead, JournalSqlPointReadResult } from './journal-sql-point-read'
import type {
  JournalDomainHistoryFrame,
  JournalDomainHistoryRequest,
  JournalDomainHistoryWork
} from './history/journal-domain-history-page'
import type { JournalDomainImportState } from './history-import/journal-domain-import-rows'

/** A chat that can't be compared answers with its error. */
export type JournalLegacyChatComparison = { revision: string; held: boolean } | { error: string }

export type JournalSqlReaderOperation =
  | { kind: 'legacy-proof'; cursor: LegacyProofCursor }
  | { kind: 'fork-prepare'; input: JournalForkPreparationInput }
  | { kind: 'chat-file-check'; chat: ReceivedChat }
  | { kind: 'history-page'; cursor: number; index: number }
  | { kind: 'history-release'; cursor: number }
  | { kind: 'fork-next'; preparationId: number }
  | { kind: 'fork-release'; preparationId: number }
  | {
      kind: 'domain-history'
      request: JournalDomainHistoryRequest
      work?: JournalDomainHistoryWork
    }
  | { kind: 'database'; operation: JournalSqlDatabaseRead }
  | { kind: 'point'; request: JournalSqlPointRead }
  | { kind: 'conversion-prepare'; sessionId: string }
  | { kind: 'import-state'; sessionId: string }
  | { kind: 'conversion-page'; conversionId: number }
  | { kind: 'conversion-release'; conversionId: number }
  | { kind: 'legacy-compare'; sessionId: string }
  | { kind: 'conversion-storage'; sessionId?: string; sizedAt?: string }

export type JournalSqlReaderRequest = { id: number; operation: JournalSqlReaderOperation }
/** Sent to an idle, opening, or busy reader: it stops queued work, closes its databases, and exits without answering. */
export type JournalSqlReaderClose = { type: 'close' }
/** A charged reply's bytes, which main releases once the caller has taken it. */
type JournalSqlReaderReplyCharge = {
  bytes?: number
  creditWaitExpired?: true
  snapshotMs?: number
  snapshotOwner?: 'fork-capture'
}
export type JournalSqlReaderReply = (
  | { type: 'legacy-proof'; id: number; page: LegacyProofPage }
  | { type: 'chat-file-checked'; id: number }
  | { type: 'fork-prepared'; id: number }
  | ({ type: 'history-page'; id: number; cursor: number; index: number } & HistoryChunk)
  | { type: 'fork-next'; id: number; result: JournalForkPreparationResult }
  | { type: 'ready' }
  | ({ type: 'page'; id: number } & JournalDomainHistoryFrame)
  | { type: 'database'; id: number; result: JournalSqlDatabaseReadResult }
  | { type: 'point'; id: number; result: JournalSqlPointReadResult }
  | { type: 'prepared'; id: number; conversion: JournalDomainImportHeader | null }
  | { type: 'import-state'; id: number; state: JournalDomainImportState }
  | { type: 'rows'; id: number; page: JournalDomainImportPage | null }
  | { type: 'released'; id: number }
  | { type: 'legacy-compare'; id: number; result: JournalLegacyChatComparison | null }
  | {
      type: 'conversion-storage'
      id: number
      storage: JournalConversionStorage | null
    }
  | { type: 'failed'; id?: number; error: JournalSqlFailure }
) &
  JournalSqlReaderReplyCharge

export type JournalSqlReaderResult = Exclude<JournalSqlReaderReply, { type: 'ready' | 'failed' }>
