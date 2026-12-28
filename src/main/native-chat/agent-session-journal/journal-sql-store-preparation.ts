import type { JournalAutomaticAnswers } from './submissions/journal-sql-automatic-submission'
import type { AgentSessionJournalOptions } from './journal-store-contracts'
import type { JournalForkInstall } from './forks/journal-fork-stages'
import type { JournalWriterHostFacts } from './writing/journal-writer-host-facts'
import type { JournalReceiptStage, JournalOperationReceipt } from './writing/journal-row-writer'
import type { JournalWriterCommit } from './writing/journal-writer-changes'

export type JournalSqlStorePreparation = JournalAutomaticAnswers & {
  captureBotUsageOwner?: AgentSessionJournalOptions['captureBotUsageOwner']
  forkInstall?: JournalForkInstall
  facts?: Omit<JournalWriterHostFacts, 'identity'>
  receipt?: JournalOperationReceipt
  /** Adopt host facts staged by prepare only after the writer acknowledges their commit. */
  settle?: (commit: JournalWriterCommit | undefined) => void
}

/** Capture host facts before admission and adopt them only after acknowledgement. */
export type JournalSqlStorePrepare = (
  context: JournalReceiptStage
) => JournalSqlStorePreparation | Promise<JournalSqlStorePreparation>
