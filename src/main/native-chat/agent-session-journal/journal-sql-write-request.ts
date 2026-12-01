import type Database from '../../sqlite/sync-database'
import type { JournalForkStages } from './journal-fork-stages'
import type { JournalSqlCommand } from './journal-sql-command'
import { applyJournalSqlMaintenance } from './journal-sql-maintenance'
import type { JournalSqlRequest, JournalSqlResponse } from './journal-sql-protocol'
import { applyJournalWriterEffect } from './journal-writer-effects'
import type { JournalLegacyCustody } from './database/journal-legacy-custody'
import { JournalSqlBatchError, type JournalSqlBatch } from './journal-sql-batch'
import { journalSqlFailure } from './journal-sql-failure'
import { assertJournalWritable } from './writing/journal-write-guards'

export type JournalSqlWriteRequest = {
  id: number
  urgent?: true
  command: Exclude<JournalSqlRequest['command'], { type: 'close' } | { type: 'promote' }>
}
type JournalSqlCommitResponse = Extract<
  JournalSqlResponse,
  { type: 'committed' | 'effects' | 'maintenance' }
>

export type JournalSqlWriteContext = {
  database: Database.Database
  executor: JournalSqlCommand
  forks: JournalForkStages
  stateDirectory: string
  legacyCustody: JournalLegacyCustody | undefined
  /** Whether the destination a durable retirement save names is still the open database. */
  destinationCurrent: (
    operation: Extract<
      Extract<JournalSqlWriteRequest['command'], { type: 'maintenance' }>['operation'],
      { kind: 'legacy-retirement-save' }
    >
  ) => boolean
}

/** A writer request's fork changes roll back with its savepoint. */
async function applyJournalSqlWriteRequest(
  context: JournalSqlWriteContext,
  request: JournalSqlWriteRequest
): Promise<JournalSqlCommitResponse> {
  const { database, executor, forks, stateDirectory } = context
  const { command, id } = request
  const checkpoint = journalSqlLeavesForksAlone(request) ? undefined : forks.checkpoint()
  try {
    if (command.type === 'maintenance') {
      if (
        command.operation.kind === 'legacy-retirement-save' &&
        !context.destinationCurrent(command.operation)
      ) {
        throw new Error('journal destination generation changed')
      }
      return {
        type: 'maintenance',
        id,
        result:
          command.operation.kind === 'fork-source-hold' ||
          command.operation.kind === 'fork-source-release' ||
          command.operation.kind === 'fork-stage-begin' ||
          command.operation.kind === 'fork-stage-page' ||
          command.operation.kind === 'fork-abort'
            ? forks.apply(command.operation, Date.now())
            : applyJournalSqlMaintenance(database, command.operation)
      }
    }
    return command.type === 'write'
      ? { type: 'committed', id, commit: await executor.apply(command.command, Date.now()) }
      : {
          type: 'effects',
          id,
          results: command.effects.map((effect) =>
            applyJournalWriterEffect(database, stateDirectory, effect, [], context.legacyCustody)
          )
        }
  } catch (error) {
    if (checkpoint) {
      forks.rollback(checkpoint)
    }
    throw error
  }
}

/** Sweep reads never touch fork stages, so take no fork snapshot. */
export function journalSqlLeavesForksAlone(request: Pick<JournalSqlRequest, 'command'>): boolean {
  const { command } = request
  return (
    command.type === 'effects' &&
    command.effects.length > 0 &&
    command.effects.every(
      (effect) =>
        effect.kind === 'sweep' &&
        (effect.operation.kind === 'legacy-custody-gate' ||
          effect.operation.kind === 'legacy-custody-end' ||
          effect.operation.kind === 'resume' ||
          (effect.operation.kind === 'candidate' && !effect.operation.mark))
    )
  )
}

/** A durable retirement save or a fork install raises the whole transaction's sync level. */
function journalSqlWriteDurability(
  requests: readonly JournalSqlWriteRequest[]
): 'normal' | 'full' | 'retirement' {
  if (
    requests.some(
      (request) =>
        request.command.type === 'maintenance' &&
        request.command.operation.kind === 'legacy-retirement-save' &&
        request.command.operation.durable
    )
  ) {
    return 'retirement'
  }
  return requests.some(
    (request) => request.command.type === 'write' && request.command.command.forkInstall
  )
    ? 'full'
    : 'normal'
}

type WriteResponse = JournalSqlCommitResponse | Extract<JournalSqlResponse, { type: 'failed' }>

export async function runJournalSqlWriteRequests(
  context: JournalSqlWriteContext,
  writer: JournalSqlBatch,
  list: JournalSqlWriteRequest[],
  state: { urgent: boolean; readOnly: boolean; fault: unknown }
): Promise<{ responses: WriteResponse[]; rolledBack: boolean }> {
  const { urgent, readOnly, fault } = state
  const readOnlyEffects = list.every(journalSqlLeavesForksAlone)
  try {
    if (fault) {
      throw fault
    }
    assertJournalWritable(readOnly, 'database')
    // Custody reads and handle teardown need no destination write lock or WAL room.
    if (readOnlyEffects) {
      const responses: JournalSqlCommitResponse[] = []
      for (const request of list) {
        responses.push(await applyJournalSqlWriteRequest(context, request))
      }
      return { responses, rolledBack: false }
    }
    const result = await writer.run(
      list,
      (request) => applyJournalSqlWriteRequest(context, request),
      journalSqlWriteDurability(list),
      urgent
    )
    context.forks.acknowledge()
    // All acknowledged commits precede a fault notice; it never retracts a successful COMMIT.
    return {
      rolledBack: false,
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
    return {
      rolledBack: outcome === 'rolled-back',
      responses: list.map((request) => ({
        type: 'failed',
        id: request.id,
        outcome,
        fatal: (fault ?? writer.fault) !== undefined,
        error: journalSqlFailure(error)
      }))
    }
  }
}
