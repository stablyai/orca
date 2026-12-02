import { lstatSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type Database from '../../sqlite/sync-database'
import { JOURNAL_ASYNC_QUESTION_INDEXES } from './database/journal-async-question-index'
import { JournalCheckpointOwner } from './database/journal-checkpoint-owner'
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
import { JOURNAL_PRODUCER_ORDINAL_INDEX } from './database/journal-producer-ordinal-index'
import { journalWalWriterRelief } from './database/journal-wal-writer-relief'
import { JournalForkStages } from './journal-fork-stages'
import { legacyDestinationFileIdentity } from './journal-legacy-retirement-files'
import { JournalSqlBatch, JournalSqlBatchError } from './journal-sql-batch'
import { JournalSqlCommand } from './journal-sql-command'
import { journalSqlFailure } from './journal-sql-failure'
import { isMutatingJournalSqlCommand, type JournalSqlResponse } from './journal-sql-protocol'
import { JournalSqlWalParking } from './journal-sql-wal-parking'
import { journalSqlTimedGate, type JournalSqlQueueClock } from './journal-sql-writer-timing'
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
    const result = await writer.run(
      list,
      (request) => applyJournalSqlWriteRequest(context, request),
      journalSqlWriteDurability(list),
      options.urgent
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

export function legacyDestinationMain(filename: string): string {
  return legacyDestinationFileIdentity(lstatSync(filename, { bigint: true }))
}

export function legacyDestinationIdentity(filename: string) {
  return { main: legacyDestinationMain(filename), wal: legacyDestinationMain(`${filename}-wal`) }
}

export async function openJournalSqlWorkerSession(
  filename: string,
  stateDirectory: string,
  gate: { ms: number }
): Promise<{
  db: Database.Database
  readOnly: boolean
  destinationMain: string | undefined
  legacyCustody: JournalLegacyCustody | undefined
  forks: JournalForkStages
  commands: JournalSqlCommand
  checkpoint: JournalCheckpointOwner | undefined
  parking: JournalSqlWalParking | undefined
  batch: JournalSqlBatch
}> {
  mkdirSync(dirname(filename), { recursive: true })
  const sourcePath = journalDatabasePath(stateDirectory)
  const beforeInitialization =
    filename === journalDomainDatabasePath(stateDirectory)
      ? observeJournalLegacyCustody(sourcePath)
      : undefined
  if (beforeInitialization) {
    await initializeJournalDomainDatabase(stateDirectory)
  }
  const opened = openJournalDomainDatabase(filename)
  const db = opened.db
  let destinationMain: string | undefined
  try {
    destinationMain = legacyDestinationMain(filename)
  } catch {
    /* Cleanup eligibility never gates opening a chat. */
  }
  const { readOnly } = opened
  const legacyCustody =
    !readOnly && beforeInitialization
      ? new JournalLegacyCustody(sourcePath, beforeInitialization)
      : undefined
  if (!readOnly) {
    db.pragma('cache_size = -16384')
    db.exec(`${JOURNAL_ASYNC_QUESTION_INDEXES};${JOURNAL_PRODUCER_ORDINAL_INDEX}`)
    runJournalTransaction(db, (writer) => writer.exec(JOURNAL_ENDED_TURN_COUNTS_SCHEMA))
  }
  const forks = new JournalForkStages(db, stateDirectory)
  const commands = new JournalSqlCommand(db, stateDirectory, forks)
  const checkpoint = readOnly
    ? undefined
    : new JournalCheckpointOwner(db, filename, { relief: journalWalWriterRelief(db, filename) })
  const parking = checkpoint ? new JournalSqlWalParking(checkpoint) : undefined
  const batch = new JournalSqlBatch(db, checkpoint && journalSqlTimedGate(checkpoint, gate))
  return {
    db,
    readOnly,
    destinationMain,
    legacyCustody,
    forks,
    commands,
    checkpoint,
    parking,
    batch
  }
}

export function didBatchMutateJournal(
  writes: readonly JournalSqlWriteRequest[],
  responses: readonly TimedJournalSqlResponse[],
  rolledBack: boolean
): boolean {
  return (
    !rolledBack &&
    responses.some((r, i) => r.type !== 'failed' && isMutatingJournalSqlCommand(writes[i]!.command))
  )
}

export function postJournalSqlWriteResponses(params: {
  writes: readonly JournalSqlWriteRequest[]
  responses: readonly TimedJournalSqlResponse[]
  depth: number
  startedAt: number
  gateMs: number
  runMs: number
  walFrames: number
  clock: JournalSqlQueueClock
  reply: (response: JournalSqlResponse) => void
}): void {
  const { writes, responses, depth, startedAt, gateMs, runMs, walFrames, clock, reply } = params
  for (const [index, response] of responses.entries()) {
    const request = writes[index]!
    reply({
      ...response,
      timing: {
        depth,
        ...clock.timing(request, startedAt, gateMs, runMs),
        batch: writes.length,
        walFrames
      }
    })
  }
}
