import type { SqlAgentSessionJournal } from './journal-sql-store'

export type JournalWorkerTurnRecovery = {
  id: string
  sessionId: string
  epoch: string
  turnId: string
  dispatchId: string
  target: 'local' | 'remote'
  text: string
  detail?: string
}

export type JournalWorkerTurnRecoveryRead = { sessionId: string } | { after: string }

export type JournalWorkerTurnRecoveryWrite =
  | { save: JournalWorkerTurnRecovery }
  | { remove: string }

const openedRecoveries = new WeakMap<SqlAgentSessionJournal, readonly JournalWorkerTurnRecovery[]>()

export function retainOpenedWorkerTurnRecoveries(
  journal: SqlAgentSessionJournal,
  records: readonly JournalWorkerTurnRecovery[] | undefined
): SqlAgentSessionJournal {
  if (records?.length) {
    openedRecoveries.set(journal, records)
  }
  return journal
}

export function takeOpenedWorkerTurnRecoveries(journal: SqlAgentSessionJournal) {
  const records = openedRecoveries.get(journal) ?? []
  openedRecoveries.delete(journal)
  return records
}
