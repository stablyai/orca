import { mapWithConcurrency } from '../../../../../shared/concurrency/map-with-concurrency'
import { PeerRunCancelResult } from '../../../../../shared/orchestration/remote-owned-wire'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  deferRemoteDispatchStop,
  listOwedRemoteStops,
  markRemoteSettlementsSent,
  recordRemoteSettlementAnswered,
  remoteResendRetryAt,
  remoteStopKey,
  type RemoteDispatchRow
} from '../../db/remote-owned/remote-dispatch-records'
import type { OwedRemoteTaskSettlement } from '../../db/remote-owned/remote-task-settlement'
import { orchestrationReader } from '../../db/reader-worker/orchestration-reader-client'
import { serverSupports } from './remote-owned-capabilities'
import { ORCHESTRATION_SETTLE_ENDED_ATTEMPT_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import {
  closeRemoteRunLink,
  getRemoteRunLink,
  listOwedRemoteRunCancels,
  remoteRunLinkPinMatches,
  remoteServerPin,
  type RemoteRunLinkRow
} from '../../db/remote-owned/remote-run-links'
import { callRemoteOwnedServer, type RemoteOwnedRuntime } from './remote-owned-calls'
import { REMOTE_SERVER_UNREACHABLE_CODES } from './remote-server-unreachable'
import { isRemoteStopProof, recordStopProofSettlement } from './remote-stop-proof-settlement'

export { isRemoteStopProof }

const STOP_TIMEOUT_MS = 60_000
const CANCEL_TIMEOUT_MS = 120_000
const TASK_SETTLE_TIMEOUT_MS = 15_000
// A long backlog goes out over several pulls.
const TASK_SETTLE_BATCH = 20
// Enough to keep one slow server from holding every other owed action back.
const RESEND_CONCURRENCY = 4

/** Codes that mean the server never answered, or this Orca never sent: a resend keeps its key. */
const NO_ANSWER_CODES = new Set([
  ...REMOTE_SERVER_UNREACHABLE_CODES,
  'invalid_runtime_response',
  'peer_changed',
  'runtime_environment_changed',
  'server_required',
  'server_pairing_changed',
  'remote_link_closed'
])

/** Refusals about the Task itself. Any other error, such as a busy database there, is asked again. */
const FINAL_TASK_REFUSALS = new Set(['task_not_startable', 'task_not_found', 'forbidden'])

/** Whether the server got the call and answered it, rather than this Orca never reaching it. */
export function serverAnswered(error: unknown): boolean {
  return error instanceof OrchestrationError && !NO_ANSWER_CODES.has(error.code)
}

/** The server answers for that link's work only under the pairing it was made with; a re-pair ends it. */
async function closeOnPairingChange(
  runtime: RemoteOwnedRuntime,
  link: RemoteRunLinkRow,
  error: unknown
): Promise<boolean> {
  if (
    error instanceof OrchestrationError &&
    (error.code === 'server_pairing_changed' || error.code === 'runtime_environment_changed')
  ) {
    const now = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(
      link.environment_id
    )
    if (!remoteRunLinkPinMatches(link, remoteServerPin(now))) {
      closeRemoteRunLink(
        runtime.parts.orchestration.getOrchestrationDb(),
        link.conversation_id,
        `The pairing with ${now.name} was re-made.`,
        (handle, type) => runtime.parts.mail.notifyMessageArrived(handle, type)
      )
      return true
    }
  }
  return false
}

/**
 * Sends the stop owed for a remote Dispatch under its current key and returns the server's receipt.
 * Only proof for the count it was sent under clears the debt; anything else leaves it owed.
 */
export async function sendOwedRemoteStop(
  runtime: RemoteOwnedRuntime,
  record: RemoteDispatchRow,
  now: () => number = Date.now
): Promise<unknown> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const link = getRemoteRunLink(db, record.conversation_id)
  if (!link) {
    return undefined
  }
  try {
    const receipt = await callRemoteOwnedServer(runtime, link, {
      method: 'orchestration.workerStop',
      params: { dispatch: record.dispatch_id },
      timeoutMs: STOP_TIMEOUT_MS,
      requestId: remoteStopKey(record),
      whileLink: ['open']
    })
    const latestDb = runtime.parts.orchestration.getOrchestrationDb()
    if (recordStopProofSettlement(latestDb, record, receipt, now())) {
      latestDb.crewChanges.notify()
    }
    return receipt
  } catch (error) {
    if (!(await closeOnPairingChange(runtime, link, error))) {
      deferRemoteDispatchStop(runtime.parts.orchestration.getOrchestrationDb(), record, {
        answered: serverAnswered(error),
        error: errorMessage(error),
        retryAt: remoteResendRetryAt(record.stop_retries, now())
      })
    }
    throw error
  }
}

/**
 * Sends the cancel an A reset owes the server for one link. B closes the peer Run and runs its
 * ordinary stop on each live worker; the debt ends when it answers that none remain.
 */
export async function sendOwedRemoteRunCancel(
  runtime: RemoteOwnedRuntime,
  link: RemoteRunLinkRow,
  now: () => number = Date.now
): Promise<void> {
  if (!link.cancel_key) {
    return
  }
  const settle = (update: { closed: boolean; answered: boolean; error: string | null }): void => {
    runtime.parts.orchestration
      .getOrchestrationDb()
      .db.prepare(
        `UPDATE remote_run_links SET
           state = CASE WHEN ? THEN 'closed' ELSE state END,
           cancel_attempt = CASE WHEN ? THEN cancel_attempt + 1 ELSE cancel_attempt END,
           cancel_retries = cancel_retries + 1,
           cancel_retry_at = CASE WHEN ? THEN NULL ELSE ? END,
           last_error = ?
         WHERE conversation_id = ? AND state = 'cancel_owed' AND cancel_key = ? AND cancel_attempt = ?`
      )
      .run(
        update.closed ? 1 : 0,
        update.answered && !update.closed ? 1 : 0,
        update.closed ? 1 : 0,
        remoteResendRetryAt(link.cancel_retries, now()),
        update.error,
        link.conversation_id,
        link.cancel_key,
        link.cancel_attempt
      )
  }
  try {
    const answer = PeerRunCancelResult.parse(
      await callRemoteOwnedServer(runtime, link, {
        method: 'orchestration.peerRunCancel',
        params: {},
        timeoutMs: CANCEL_TIMEOUT_MS,
        requestId: `${link.cancel_key}.${link.cancel_attempt}`,
        whileLink: ['cancel_owed']
      })
    )
    settle({
      closed: answer.remaining === 0,
      answered: true,
      error:
        answer.remaining === 0 ? null : `${answer.remaining} workers there are not proven stopped.`
    })
  } catch (error) {
    if (await closeOnPairingChange(runtime, link, error)) {
      return
    }
    settle({
      closed: false,
      answered: serverAnswered(error),
      error: errorMessage(error)
    })
  }
}

/**
 * Tells the server the result this Orca, the Run's coordinator, set for a Task whose worker ended
 * there without one. The server takes it only for its newest attempt and an open Task.
 */
async function sendOwedRemoteTaskSettlement(
  runtime: RemoteOwnedRuntime,
  db: OrchestrationDb,
  owed: OwedRemoteTaskSettlement
): Promise<void> {
  try {
    await callRemoteOwnedServer(runtime, owed, {
      method: 'orchestration.taskUpdate',
      params: {
        id: owed.task_id,
        endedAttempt: { dispatchId: owed.dispatch_id, status: owed.status },
        result: owed.result ?? undefined
      },
      timeoutMs: TASK_SETTLE_TIMEOUT_MS,
      whileLink: ['open']
    })
  } catch (error) {
    if (await closeOnPairingChange(runtime, owed, error)) {
      return
    }
    if (!(error instanceof OrchestrationError && FINAL_TASK_REFUSALS.has(error.code))) {
      throw error
    }
  }
  recordRemoteSettlementAnswered(db, owed.dispatch_id)
}

/** One batch of the Tasks settled here, from `after` on, and where the next one starts: past any the
 *  server keeps failing, so those never hold newer ones back. An older server, which would settle a
 *  Task without checking the attempt, gets nothing until it is updated. */
export async function sendOwedRemoteTaskSettlements(
  runtime: RemoteOwnedRuntime,
  db: OrchestrationDb,
  environmentId: string,
  after: number
): Promise<number> {
  const batch = await orchestrationReader().read(db, 'owedRemoteTaskSettlements', {
    environmentId,
    after,
    limit: TASK_SETTLE_BATCH
  })
  if (batch.length === 0) {
    return 0
  }
  const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(environmentId)
  if (
    !(await serverSupports(runtime, server, ORCHESTRATION_SETTLE_ENDED_ATTEMPT_RUNTIME_CAPABILITY))
  ) {
    return after
  }
  // Before the calls: the server's echo can come home ahead of its answer.
  const sent = markRemoteSettlementsSent(db, batch)
  await mapWithConcurrency(
    batch.filter((owed) => sent.has(owed.dispatch_id)),
    RESEND_CONCURRENCY,
    (owed) => sendOwedRemoteTaskSettlement(runtime, db, owed).catch(() => undefined)
  )
  return batch.length < TASK_SETTLE_BATCH ? 0 : (batch.at(-1)?.position ?? 0)
}

/** Everything this Orca owes one server, resent from its pull loop until the server answers for it. */
export async function resendOwedRemoteActions(
  runtime: RemoteOwnedRuntime,
  db: OrchestrationDb,
  environmentId: string,
  options: { now?: () => number } = {}
): Promise<void> {
  const now = options.now ?? Date.now
  const due = (retryAt: number | null) => retryAt === null || retryAt <= now()
  const actions: (() => Promise<unknown>)[] = [
    ...listOwedRemoteStops(db, environmentId, now()).map(
      (record) => () => sendOwedRemoteStop(runtime, record, now)
    ),
    ...listOwedRemoteRunCancels(db, environmentId)
      .filter((link) => due(link.cancel_retry_at))
      .map((link) => () => sendOwedRemoteRunCancel(runtime, link, now))
  ]
  await mapWithConcurrency(actions, RESEND_CONCURRENCY, (action) => action().catch(() => undefined))
}
