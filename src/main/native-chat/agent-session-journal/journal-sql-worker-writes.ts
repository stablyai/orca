import { JournalSqlBatchError, type JournalSqlBatch } from './journal-sql-batch'
import { journalSqlFailure } from './journal-sql-failure'
import type { JournalSqlResponse } from './journal-sql-protocol'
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
