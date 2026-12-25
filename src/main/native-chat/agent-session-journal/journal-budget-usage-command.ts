import { botBudgetSubmissionStatus } from './bot-budget-admission'
import type Database from '../../sqlite/sync-database'
import type { JournalWriterCommand } from './writing/journal-writer-command'
import { recordBotBudgetUsage } from './bot-budget-usage-ledger'
import { finishJournalSqlCommand } from './journal-sql-command-result'

export function applyJournalBudgetUsageCommand(
  db: Database.Database,
  directory: string,
  command: JournalWriterCommand & {
    operation: Extract<JournalWriterCommand['operation'], { kind: 'budget-usage' | 'budget-check' }>
  }
) {
  const { target } = command
  const { operation } = command
  if (operation.kind === 'budget-usage') {
    recordBotBudgetUsage(db, target, operation.observation)
  }
  const value =
    operation.kind === 'budget-check'
      ? botBudgetSubmissionStatus(
          db,
          target,
          operation.clientMessageId,
          command.facts?.budgetDecisionAt ?? command.savedAt ?? Date.now(),
          operation.source,
          command.facts?.botUsageOwner
        )
      : undefined
  const head = db
    .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?')
    .get(target.sessionId, target.epoch)
  if (!head) {
    throw new Error('Usage targets a retired journal epoch')
  }
  return finishJournalSqlCommand(
    db,
    directory,
    command,
    {
      cursor: { epoch: target.epoch, sequence: Number(head.last_sequence) },
      inputChanged: operation.kind === 'budget-usage',
      items: [],
      cards: [],
      receipts: []
    },
    value,
    []
  )
}
