import { lstatSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type Database from '../../../sqlite/sync-database'
import { JOURNAL_ASYNC_QUESTION_INDEXES } from '../database/journal-async-question-index'
import { runJournalTransaction } from '../database/journal-database'
import {
  initializeJournalDomainDatabase,
  openJournalDomainDatabase
} from '../database/journal-domain-database'
import { installJournalEndedTurnCounts } from '../database/journal-ended-turn-counts'
import { journalDatabasePath, journalDomainDatabasePath } from '../database/journal-host-database'
import {
  JournalLegacyCustody,
  observeJournalLegacyCustody
} from '../database/journal-legacy-custody'
import { legacyDestinationFileIdentity } from '../legacy-retirement/journal-legacy-retirement-files'
import { JournalSqlBatchError, type JournalSqlBatch } from './journal-sql-batch'
import { journalSqlStorageFailure } from './journal-sql-full-disk'
import type { JournalSqlResponse } from './journal-sql-protocol'
import { JournalSqlWriteVolumeDatabase } from '../database/journal-sql-write-volume-database'
import {
  applyJournalSqlWriteRequest,
  journalSqlLeavesForksAlone,
  journalSqlWriteDurability,
  type JournalSqlCommitResponse,
  type JournalSqlWriteContext,
  type JournalSqlWriteRequest
} from './journal-sql-write-request'
import { assertJournalWritable } from '../writing/journal-write-guards'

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
  measureWriteVolume?: boolean,
  initialized = false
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
  if (beforeInitialization && !initialized) {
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
    runJournalTransaction(db, (writer) => installJournalEndedTurnCounts(writer))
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
    const apply = (request: JournalSqlWriteRequest) => applyJournalSqlWriteRequest(context, request)
    const database = context.database
    // Only step writes can share a batch. Control writes keep their own busy timeout.
    const first = list[0]?.command
    const kind = first?.type === 'write' ? first.command.operation.kind : undefined
    const result = await writer.run(
      list,
      database instanceof JournalSqlWriteVolumeDatabase
        ? async (request) => {
            const { value, volume } = await database.measureWrite(() => apply(request))
            return volume ? { ...value, writeVolume: volume } : value
          }
        : apply,
      journalSqlWriteDurability(list),
      // Row removals share the provider output's sink, where one failed write stops the agent.
      kind === 'steps' || kind === 'tombstone' ? 'retry' : 'fail'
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
              error: journalSqlStorageFailure(outcome.error, context.stateDirectory)
            }
      )
    }
  } catch (error) {
    if (!readOnlyEffects) {
      context.forks.rollback()
    }
    const outcome = error instanceof JournalSqlBatchError ? error.outcome : 'not-dispatched'
    fault ??= writer.fault
    const failure = journalSqlStorageFailure(error, context.stateDirectory)
    return {
      rolledBack: outcome === 'rolled-back',
      fault,
      responses: list.map((request) => ({
        type: 'failed',
        id: request.id,
        outcome,
        fatal: fault !== undefined,
        error: failure
      }))
    }
  }
}
