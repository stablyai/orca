import { journalSqlSourceFailure } from '../../agent-session-journal/journal-sql-failure'
import {
  classifyJournalOpenFailure,
  isJournalWrittenByNewerOrca
} from '../../agent-session-journal/replay/journal-open-failure'
import { JournalOutcomeDecodeError } from '../../agent-session-journal/writing/journal-write-guards'

export function isPermanentJournalFailure(error: unknown): boolean {
  return (
    journalSqlSourceFailure(error).sourceContent !== undefined ||
    classifyJournalOpenFailure(error) === 'journalCorrupt' ||
    isJournalWrittenByNewerOrca(error) ||
    error instanceof JournalOutcomeDecodeError
  )
}

export type RecoveryRetry = { delay: number; due: number }

export function deferRecovery(now: number, retry?: RecoveryRetry): RecoveryRetry {
  const delay = retry ? Math.min(300_000, retry.delay * 2) : 10_000
  return { delay, due: now + delay }
}
