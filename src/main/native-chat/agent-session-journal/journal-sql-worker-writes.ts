import { lstatSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type Database from '../../sqlite/sync-database'
import { JOURNAL_ASYNC_QUESTION_INDEXES } from './database/journal-async-question-index'
import { JOURNAL_SUBMISSION_ACCEPTED_FENCE_INDEX } from './database/journal-submission-window-indexes'
import { hasJournalTableIndex } from './journal-sql-index-presence'
import { runJournalTransaction } from './database/journal-database'
import {
  initializeJournalDomainDatabase,
  openJournalDomainDatabase
} from './database/journal-domain-database'
import { JOURNAL_ENDED_TURN_COUNTS_SCHEMA } from './database/journal-ended-turn-counts'
import { journalDatabasePath, journalDomainDatabasePath } from './database/journal-host-database'
import {
  JournalLegacyCustody,
  observeJournalLegacyCustody
} from './database/journal-legacy-custody'
import { legacyDestinationFileIdentity } from './journal-legacy-retirement-files'
import { JournalSqlBatchError, type JournalSqlBatch } from './journal-sql-batch'
import { journalSqlFailure } from './journal-sql-failure'
import type { JournalSqlResponse } from './journal-sql-protocol'
import { JournalSqlWriteVolumeDatabase } from './database/journal-sql-write-volume-database'
import {
  applyJournalSqlWriteRequest,
  journalSqlLeavesForksAlone,
  journalSqlWriteDurability,
  type JournalSqlCommitResponse,
  type JournalSqlWriteContext,
  type JournalSqlWriteRequest
} from './journal-sql-write-request'
import { assertJournalWritable } from './writing/journal-write-guards'

export type TimedJournalSqlResponse =
  | JournalSqlCommitResponse
  | Extract<JournalSqlResponse, { type: 'failed' }>

export type JournalSqlWorkerWriteResult = {
  responses: TimedJournalSqlResponse[]
  rolledBack: boolean
  fault: unknown
}

export async function openJournalSqlWorkerDatabase(
  filename: string,
  stateDirectory: string,
  measureWriteVolume?: boolean
): Promise<{
  db: Database.Database
  readOnly: boolean
  destinationMain: string | undefined
  legacyCustody: JournalLegacyCustody | undefined
}> {
  mkdirSync(dirname(filename), { recursive: true })
  const sourcePath = journalDatabasePath(stateDirectory)
  // Guard against losing a source while initialization reads it. The anchor is captured below.
  const beforeInitialization =
    filename === journalDomainDatabasePath(stateDirectory)
      ? observeJournalLegacyCustody(sourcePath)
      : undefined
  if (beforeInitialization) {
    await initializeJournalDomainDatabase(stateDirectory)
  }
  const opened = openJournalDomainDatabase(filename, measureWriteVolume)
  const { db, readOnly } = opened
  const destinationMain = captureJournalDestinationMain(filename)
  const legacyCustody =
    !readOnly && beforeInitialization
      ? new JournalLegacyCustody(sourcePath, beforeInitialization)
      : undefined
  if (!readOnly) {
    // Keep hot B-tree index pages warm on the single writer; idleShrinkTimer trims via shrink_memory.
    db.pragma('cache_size = -16384')
    db.exec(JOURNAL_ASYNC_QUESTION_INDEXES)
    runJournalTransaction(db, (writer) => writer.exec(JOURNAL_ENDED_TURN_COUNTS_SCHEMA))
  }
  return { db, readOnly, destinationMain, legacyCustody }
}

export function captureJournalDestinationMain(filename: string): string | undefined {
  try {
    return legacyDestinationFileIdentity(lstatSync(filename, { bigint: true }))
  } catch {
    /* Cleanup eligibility never gates opening a chat. */
    return undefined
  }
}

export function journalDestinationMatches(
  filename: string,
  destinationMain: string | undefined,
  destination?: unknown
): boolean {
  const main = legacyDestinationFileIdentity(lstatSync(filename, { bigint: true }))
  if (destinationMain !== main) {
    return false
  }
  if (!destination) {
    return true
  }
  const wal = legacyDestinationFileIdentity(lstatSync(`${filename}-wal`, { bigint: true }))
  return JSON.stringify(destination) === JSON.stringify({ main, wal })
}

function ensureJournalSwitchIndexesBeforeBatch(
  db: Database.Database,
  list: readonly JournalSqlWriteRequest[]
): void {
  const hasSwitchDivider = list.some(
    (request) =>
      request.command.type === 'write' &&
      request.command.command.operation.kind === 'item' &&
      request.command.command.operation.body.kind === 'status' &&
      request.command.command.operation.body.presentation ===
        AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
  )
  if (
    !hasSwitchDivider ||
    hasJournalTableIndex(db, 'journal_submission_attempts', 'journal_submission_accepted_fence')
  ) {
    return
  }
  try {
    db.exec(JOURNAL_SUBMISSION_ACCEPTED_FENCE_INDEX)
  } catch {
    /* Best-effort DDL: the fallback query stays exact when index creation cannot run. */
  }
}

export async function runJournalSqlWorkerWrites(
  context: JournalSqlWriteContext,
  writer: JournalSqlBatch,
  list: JournalSqlWriteRequest[],
  options: { urgent: boolean; readOnly: boolean; fault: unknown }
): Promise<JournalSqlWorkerWriteResult> {
  let { fault } = options
  const readOnlyEffects = list.every(journalSqlLeavesForksAlone)
  try {
    if (fault) {
      throw fault
    }
    assertJournalWritable(options.readOnly, 'database')
    // Custody reads and handle teardown need no destination write lock or WAL room.
    if (readOnlyEffects) {
      const responses: JournalSqlCommitResponse[] = []
      for (const request of list) {
        responses.push(await applyJournalSqlWriteRequest(context, request))
      }
      return { responses, rolledBack: false, fault }
    }
    ensureJournalSwitchIndexesBeforeBatch(context.database, list)
    const apply = (request: JournalSqlWriteRequest) => applyJournalSqlWriteRequest(context, request)
    const database = context.database
    const result = await writer.run(
      list,
      database instanceof JournalSqlWriteVolumeDatabase
        ? async (request) => {
            const { value, volume } = await database.measureWrite(() => apply(request))
            return volume ? { ...value, writeVolume: volume } : value
          }
        : apply,
      journalSqlWriteDurability(list)
    )
    context.forks.acknowledge()
    // All acknowledged commits precede a fault notice; it never retracts a successful COMMIT.
    return {
      rolledBack: false,
      fault,
      responses: result.outcomes.map((outcome, index) =>
        outcome.committed
          ? outcome.value
          : {
              type: 'failed',
              id: list[index]!.id,
              outcome: 'rolled-back',
              error: journalSqlFailure(outcome.error)
            }
      )
    }
  } catch (error) {
    if (!readOnlyEffects) {
      context.forks.rollback()
    }
    const outcome = error instanceof JournalSqlBatchError ? error.outcome : 'not-dispatched'
    fault ??= writer.fault
    return {
      rolledBack: outcome === 'rolled-back',
      fault,
      responses: list.map((request) => ({
        type: 'failed',
        id: request.id,
        outcome,
        fatal: fault !== undefined,
        error: journalSqlFailure(error)
      }))
    }
  }
}
