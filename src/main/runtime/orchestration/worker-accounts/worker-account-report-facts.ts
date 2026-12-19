import { readWorkerPresence } from '../db/worker-presence/worker-presence-store'
import type { OrchestrationDb } from '../db/orchestration-db'

/**
 * The account a usage-limited worker ran on, for its coordinator's report: ids only. A coordinator
 * that gave the worker its login picks the next account from this; usage itself is read only on
 * the coordinator, which owns the refreshable logins.
 */
export function usageLimitAccountFacts(
  db: OrchestrationDb,
  dispatchId: string,
  failureKind: string | undefined
): { account?: { agent: string; accountId: string }; restGeneration?: number } {
  if (failureKind !== 'usageLimitReached') {
    return {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these two columns.
  const row = db.db
    .prepare(
      `SELECT json_extract(start_options, '$.account.agent') AS agent,
              json_extract(start_options, '$.account.accountId') AS accountId
       FROM worker_dispatches WHERE dispatch_id = ? AND json_valid(start_options)`
    )
    .get(dispatchId) as { agent: unknown; accountId: unknown } | undefined
  if (typeof row?.agent !== 'string' || typeof row.accountId !== 'string') {
    return {}
  }
  // The stop this report is about: a switch moves the worker only while it still rests there.
  const generation = readWorkerPresence(db, dispatchId)?.generation
  return {
    account: { agent: row.agent, accountId: row.accountId },
    ...(generation !== undefined ? { restGeneration: generation } : {})
  }
}
