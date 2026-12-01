import { existsSync } from 'node:fs'
import type Database from '../../sqlite/sync-database'
import { openJournalDomainDatabase } from './database/journal-domain-database'
import {
  compactAndSwapJournalDomainDatabase,
  type JournalVacuumCompactionResult,
  type JournalVacuumSwapHooks
} from './database/journal-domain-vacuum-compaction'
import { recoverInterruptedVacuumCompaction } from './database/journal-domain-vacuum-files'
import { journalSqlFailure } from './journal-sql-failure'
import type { JournalSqlRequest, JournalSqlResponse } from './journal-sql-protocol'

export type JournalSqlWorkerVacuumHost = {
  readonly filename: string
  readonly getDb: () => Database.Database | undefined
  readonly getReadOnly: () => boolean
  readonly getFault: () => unknown
  readonly setFault: (error: unknown) => void
  readonly isClosing: () => boolean
  readonly hasActiveWork: () => boolean
  readonly closeCheckpoint: () => Promise<void>
  readonly closeLiveDb: () => void
  readonly restoreCheckpoint: (db: Database.Database) => void
  readonly reopenWriter: (opened: { db: Database.Database; readOnly: boolean }) => void
  readonly closePort: () => void
  readonly reply: (response: JournalSqlResponse) => void
}

/** Serialized writer-worker execution for one-time `VACUUM INTO` + atomic swap + reopen. */
export async function runJournalSqlWorkerVacuum(
  host: JournalSqlWorkerVacuumHost,
  id: number,
  command: Extract<JournalSqlRequest['command'], { type: 'compact-vacuum' }>,
  options: { hooks?: JournalVacuumSwapHooks; recover?: (dbPath: string) => void } = {}
): Promise<void> {
  const initialDb = host.getDb()
  if (host.getFault() || !initialDb) {
    host.reply({
      type: 'failed',
      id,
      outcome: 'not-dispatched',
      error: journalSqlFailure(host.getFault() ?? new Error('journal SQL owner is closed'))
    })
    return
  }
  if (host.getReadOnly()) {
    host.reply({ type: 'compact-vacuum', id, result: { status: 'busy', reason: 'read-only' } })
    return
  }
  if (host.hasActiveWork()) {
    host.reply({ type: 'compact-vacuum', id, result: { status: 'busy', reason: 'active-work' } })
    return
  }

  await host.closeCheckpoint()

  const liveDb = host.getDb()
  if (host.isClosing() || host.getFault() || !liveDb || host.hasActiveWork()) {
    if (!host.isClosing() && liveDb) {
      host.restoreCheckpoint(liveDb)
    }
    host.reply({
      type: 'compact-vacuum',
      id,
      result: { status: 'busy', reason: host.isClosing() ? 'closing' : 'active-work' }
    })
    return
  }

  let closedLiveDb = false
  let result: JournalVacuumCompactionResult | undefined
  let compactionError: unknown
  try {
    result = compactAndSwapJournalDomainDatabase({
      db: liveDb,
      dbPath: host.filename,
      closeLiveDb: () => {
        host.closeLiveDb()
        closedLiveDb = true
      },
      allowTrailingNewRows: command.allowTrailingNewRows,
      minCursorRowId: command.minCursorRowId,
      hooks: { now: command.now, ...options.hooks }
    })
  } catch (error) {
    compactionError = error
  }

  if (closedLiveDb) {
    try {
      // Never open a missing path: on Windows double-rename failure, creating an empty DB
      // would cause next-boot recovery to discard the real database preserved in `.bak`.
      if (!existsSync(host.filename)) {
        ;(options.recover ?? recoverInterruptedVacuumCompaction)(host.filename)
      }
      if (!existsSync(host.filename)) {
        throw new Error(
          'journal database missing after swap; backup preserved for next-boot recovery'
        )
      }
      host.reopenWriter(openJournalDomainDatabase(host.filename))
    } catch (reopenError) {
      host.setFault(reopenError)
      host.reply({
        type: 'failed',
        id,
        fatal: true,
        outcome: 'not-dispatched',
        error: journalSqlFailure(reopenError)
      })
      host.closeLiveDb()
      host.closePort()
      return
    }
  } else if (!host.isClosing()) {
    const stillOpen = host.getDb()
    if (stillOpen) {
      host.restoreCheckpoint(stillOpen)
    }
  }

  if (compactionError !== undefined) {
    host.reply({
      type: 'failed',
      id,
      outcome: 'not-dispatched',
      error: journalSqlFailure(compactionError)
    })
    return
  }
  host.reply({ type: 'compact-vacuum', id, result: result! })
}
