// One connection per profile; instance locks exclude other processes and host teardown closes it last.

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type Database from '../../../sqlite/sync-database'
import { SqliteIdleShrinkTimer } from '../../../sqlite/row-cache/sqlite-idle-shrink-timer'
import {
  openJournalDatabase,
  runJournalTransaction,
  type OpenJournalDatabase
} from './journal-database'
import { journalOpenRefusalError } from '../replay/journal-open-failure'
import { JournalCheckpointOwner } from './journal-checkpoint-owner'
import { readJournalSessionEpoch } from '../durable-rows/journal-row-table'
import { AgentSessionJournalError } from '../writing/journal-write-guards'

const JOURNAL_DATABASE_FILE = 'agent-session-journal.db'

export function journalDatabasePath(stateDirectory: string): string {
  return join(stateDirectory, JOURNAL_DATABASE_FILE)
}

export function journalDomainDatabasePath(stateDirectory: string): string {
  return join(stateDirectory, 'agent-session-domain.db')
}

/** Left by a journal worker that meets a damaged page; the next open checks the file and repairs it. */
export function journalDamageMarkPath(stateDirectory: string): string {
  return `${journalDomainDatabasePath(stateDirectory)}.damaged`
}

/** Names this start of the app to its workers, so a repair that failed is not tried again in it. */
export const JOURNAL_HOST_START = 'orca-journal-host-start'

/** The Orca version that copied this profile; its original journal stays until a later version runs. */
export const JOURNAL_LEGACY_CONVERTED_BY = 'journal.legacy-converted-by.v1'

/** This host's own release: the desktop's, or the bundle orcad stamps for itself at start. */
export function journalRunningOrcaVersion(): string | null {
  return process.env.ORCA_APP_VERSION?.trim() || null
}

export class JournalHostDatabase {
  private connection: Database.Database | null
  readonly readOnly: boolean
  private stranded = false
  private readonly checkpoint: JournalCheckpointOwner | undefined
  private readonly idleShrink = new SqliteIdleShrinkTimer()
  private readonly getShrinkableDb = (): Database.Database | null =>
    this.closing ? null : this.connection
  private closing: Promise<void> | undefined
  /** Identifies the open transaction; drafts staged in a rolled-back one must not be built on. */
  transactionNumber = 0

  private constructor(
    opened: OpenJournalDatabase,
    readonly stateDirectory: string
  ) {
    this.connection = opened.db
    this.readOnly = opened.readOnly
    if (!this.readOnly) {
      this.checkpoint = new JournalCheckpointOwner(opened.db, journalDatabasePath(stateDirectory))
    }
    this.idleShrink.schedule(this.getShrinkableDb)
  }

  static open(stateDirectory: string): JournalHostDatabase {
    mkdirSync(stateDirectory, { recursive: true })
    return new JournalHostDatabase(
      openJournalDatabase(journalDatabasePath(stateDirectory)),
      stateDirectory
    )
  }

  get isClosed(): boolean {
    return this.connection === null
  }

  get db(): Database.Database {
    const connection = this.connection
    if (!connection || this.closing) {
      throw new AgentSessionJournalError('journal_closed', 'the chat journal database is closed')
    }
    if (this.stranded) {
      this.rollBackStrandedTransaction(connection)
    }
    this.idleShrink.schedule(this.getShrinkableDb)
    return connection
  }

  async sessionEpoch(sessionId: string): Promise<string | null> {
    return readJournalSessionEpoch(this.db, sessionId)
  }

  transaction<T>(run: (db: Database.Database) => T, committed?: (result: T) => void): T {
    const db = this.db
    this.transactionNumber += 1
    const result = runJournalTransaction(db, run, () => {
      this.stranded = true
    })
    committed?.(result)
    this.checkpoint?.afterCommit()
    return result
  }

  /** Autocommit maintenance may commit earlier statements even when a later statement fails. */
  writeAutocommit<T>(run: (db: Database.Database) => T): T {
    const db = this.db
    try {
      return run(db)
    } finally {
      this.checkpoint?.afterCommit()
    }
  }

  /** Close after stores drain; preserve failed-close handles for teardown retry. */
  close(): Promise<void> {
    this.idleShrink.clear()
    this.closing ??= this.finishClose().catch((error: unknown) => {
      this.closing = undefined
      throw error
    })
    return this.closing
  }

  private async finishClose(): Promise<void> {
    this.idleShrink.clear()
    await this.checkpoint?.close()
    this.connection?.close()
    this.connection = null
  }

  /** Retry stranded ROLLBACK before every use; uncommitted shared state must never reach another chat. */
  private rollBackStrandedTransaction(connection: Database.Database): void {
    if (connection.isTransaction) {
      try {
        connection.exec('ROLLBACK')
      } catch (error) {
        throw journalOpenRefusalError(error)
      }
    }
    this.stranded = false
  }
}
