import { createHash } from 'node:crypto'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { AgentSessionJournalError } from '../../../../native-chat/agent-session-journal/writing/journal-write-guards'
import { resolveStructuredWorkerIdentityForSession } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import { isSenderOwnRejection } from './chat-worker-error-words'
import { readChatRequestError, unrecordedChatRequestError } from './chat-request-error-read'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { observeWorker } from './worker-presence-report'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { redactFailure } from './worker-turn-stop-wording'
import {
  presenceReportId,
  workerTurnStopDispatchId,
  type WorkerRequestError,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import { endsWorkerAttempt } from './worker-turn-failure-settlement'
import { PROVIDER_TURN_FAILURE_KIND } from '../../db/dispatch-context/dispatch-worker-result'
import { settleCurrentChatWorkerTurn } from './chat-worker-turn-failure-recovery'
import {
  REQUEST_FENCE,
  chatWorkerRemoteAttachment,
  reportRemoteChatWorkerError
} from './remote-chat-worker-error'
import { readChatWorkerUsageLimit } from './chat-worker-usage-limit-read'
import { parsePayload } from './chat-worker-usage-limit-stall-report'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { observeWorkerEnd } from '../lifecycle/worker-exit-observation'

type ChatWorkerDispatch = { dispatch: DispatchContextRow; from: string }

function movedOnSince(db: OrchestrationDb, dispatchId: string, seen: number | undefined): boolean {
  const now = readWorkerPresence(db, dispatchId)
  return now !== null && now.generation !== seen && !now.fence?.startsWith(REQUEST_FENCE)
}

/** The open Dispatch this session works, as a chat assignee or as a structured worker. */
export function chatWorkerDispatches(sessionId: string, db: OrchestrationDb): ChatWorkerDispatch[] {
  const found: ChatWorkerDispatch[] = []
  if (isOrcaSessionId(sessionId)) {
    // A `/clear` successor keeps its root's address, so the Dispatch names the root.
    const address = formatOrcaSessionAddress(canonicalOrcaSessionId(sessionId))
    const dispatch = db.getActiveDispatchForTerminal(address)
    if (dispatch) {
      found.push({ dispatch, from: address })
    }
  }
  const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
  const dispatch = worker && db.getActiveDispatchForTerminal(worker.handle, worker.paneKey)
  if (worker && dispatch && !found.some((entry) => entry.dispatch.id === dispatch.id)) {
    found.push({ dispatch, from: worker.handle })
  }
  return found
}

/** The id builds before the presence table gave a failed request's report. */
function escalationId(dispatchId: string, request: StructuredAgentSessionRequestFailure): string {
  return `msg_chaterr_${createHash('sha256')
    .update(JSON.stringify([dispatchId, request.sessionId, request.kind, request.id]))
    .digest('hex')
    .slice(0, 24)}`
}

/** This Dispatch's latest mail to its coordinator is its usage-limit escalation, and the worker
 *  was sent nothing since: no new work met the limit. A stall reminder is no new cutoff. */
function lastReportWasUsageLimit(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  from: string
): boolean {
  const row = db.db
    .prepare(
      `SELECT id, sequence,
         CASE WHEN json_valid(payload) THEN json_extract(payload, '$.failureKind') END AS kind,
         CASE WHEN json_valid(payload) THEN json_extract(payload, '$.dispatchId') END AS dispatch
         FROM messages WHERE to_handle = ? AND from_handle = ? ORDER BY sequence DESC LIMIT 1`
    )
    .get(dispatchReportMailbox(db, dispatch), from)
  if (row?.kind !== 'usageLimitReached' || row.dispatch !== dispatch.id) {
    return false
  }
  const cutoff = escalationSequence(db, dispatch.id, row)
  if (cutoff === undefined) {
    return false
  }
  const sentSince = db.db
    .prepare(
      'SELECT 1 FROM messages WHERE to_handle = ? AND sequence > ? AND from_handle != ? LIMIT 1'
    )
    // A background task's wake is no new work.
    .get(`dispatch:${dispatch.id}`, cutoff, BACKGROUND_WAKE_SENDER)
  return sentSince === undefined
}

/** Whether the chat's last agent run may still be running; `exited` only when proven ended. */
export type ChatWorkerRunLiveness = (
  sessionId: string
) => Promise<'live' | 'unverifiable' | 'exited'>

/** Lets a restart that failed on a proven-ended agent settle its Dispatch instead of reporting a rest.
 *  `settledRun` is read as the failure arrives: a lease adjudicated later does not explain this refusal. */
export type ChatWorkerRestartFailure = {
  runtimeId: string
  /** The lease's run fence once adjudicated with no handoff under way; null otherwise. */
  settledRun: (sessionId: string) => number | null
  runLiveness: ChatWorkerRunLiveness
  /** Read again with no await before settling: an agent started meanwhile keeps its Dispatch. */
  idleNow: (sessionId: string) => boolean
}

/** A stall reminder is no new cutoff: mail since the escalation it followed up is still new work. */
function escalationSequence(
  db: OrchestrationDb,
  dispatchId: string,
  latest: { id?: unknown; sequence?: unknown }
): number | undefined {
  const row = typeof latest.id === 'string' ? db.getMessageById(latest.id) : null
  if (parsePayload(row?.payload ?? null)?.stalledSince === undefined) {
    return typeof latest.sequence === 'number' ? latest.sequence : undefined
  }
  const generation = readWorkerPresence(db, dispatchId)?.reportedGeneration
  return generation == null
    ? undefined
    : db.getMessageById(presenceReportId(dispatchId, generation))?.sequence
}

/** Capture authority synchronously; notification bookkeeping never rejects a committed write. */
export async function escalateChatWorkerError(
  request: StructuredAgentSessionRequestFailure,
  deps: WorkerTurnStopReportDeps,
  restart?: ChatWorkerRestartFailure
): Promise<void> {
  // Before any await: a refusal while the lease was unreconciled or conflicted proves nothing.
  const failedRun = restart?.settledRun(request.sessionId) ?? null
  try {
    const db = deps.getDb()
    const recovery = request.recovery
    const targets =
      db && recovery?.target !== 'remote'
        ? chatWorkerDispatches(request.sessionId, db).filter(
            ({ dispatch }) => !recovery || dispatch.id === recovery.dispatchId
          )
        : []
    const remote =
      db && targets.length === 0 && recovery?.target !== 'local'
        ? chatWorkerRemoteAttachment(request.sessionId, db)
        : null
    if (!db) {
      return
    }
    if (
      (targets.length === 0 && !remote) ||
      (recovery && remote && workerTurnStopDispatchId(remote.target) !== recovery.dispatchId)
    ) {
      if (recovery) {
        await request.turn?.writeRecovery({ remove: recovery.id })
      }
      return
    }
    // What the worker did next is the newer fact: a retry it started meanwhile is not stopped.
    const seen = targets.map(({ dispatch }) => readWorkerPresence(db, dispatch.id)?.generation)
    const error = recovery
      ? { kind: PROVIDER_TURN_FAILURE_KIND, text: recovery.text, detail: recovery.detail }
      : await readChatRequestError(request).catch((error: unknown) => {
          if (error instanceof AgentSessionJournalError && error.code === 'journal_closed') {
            return null
          }
          if (!request.death?.rootGone) {
            throw error
          }
          // Committed journal details can be unavailable even though the host proved this exit.
          return unrecordedChatRequestError(request)
        })
    if (!error || (!recovery && isSenderOwnRejection(error))) {
      return
    }
    const { kind } = error
    const text = redactFailure(error.text)
    const detail = error.detail && redactFailure(error.detail)
    const limit =
      kind === 'usageLimitReached' && request.kind === 'turn'
        ? await readChatWorkerUsageLimit(request.sessionId, request.id)
        : null
    const requestError: WorkerRequestError = {
      text,
      ...(detail ? { detail } : {}),
      ...(kind ? { kind } : {}),
      ...(limit ? { usageLimit: limit } : {}),
      facts: {
        sessionId: request.sessionId,
        agent: request.agent,
        turnOutcome: request.outcome,
        requestId: request.id,
        ...(kind ? { failureKind: kind } : {}),
        error: text,
        ...(detail ? { detail } : {}),
        ...(limit?.resetsAt !== undefined
          ? { resetsAt: new Date(limit.resetsAt).toISOString() }
          : {}),
        ...(limit?.continuesAt !== undefined
          ? { continuesAt: new Date(limit.continuesAt).toISOString() }
          : {}),
        ...(limit?.continues ? { orcaContinues: true } : {})
      }
    }
    // The turn ended on a failure its provider's own retries could not recover: the attempt is over.
    const turnFailure =
      request.kind === 'turn' && request.outcome === 'failure' && endsWorkerAttempt(requestError)
        ? { turnKey: `${request.sessionId}:${request.id}`, requestError }
        : null
    if (recovery && !turnFailure) {
      await request.turn?.writeRecovery({ remove: recovery.id })
      return
    }
    if (remote) {
      if (turnFailure) {
        await reportRemoteChatWorkerError(db, request, remote, turnFailure, deps)
      }
      return
    }
    // A worker an earlier Orca started that can't come back after the restart: nothing runs it, and each
    // mail would only fail the same restart again, so the Dispatch fails once and its Task can start
    // again. Unknown liveness is no proof, and a worker of this Orca, or a chat assigned a Task directly
    // (it has no worker row to say who started it), reports a rest as before.
    const startedEarlier = (dispatchId: string): boolean => {
      const worker = db.getWorkerDispatch(dispatchId)
      return worker !== undefined && worker.runtime_epoch !== restart?.runtimeId
    }
    const ended =
      restart &&
      kind === 'restartFailed' &&
      failedRun !== null &&
      targets.every(({ dispatch }) => startedEarlier(dispatch.id))
        ? (await restart.runLiveness(request.sessionId).catch(() => 'unverifiable')) === 'exited'
        : false
    const settlements: Promise<void>[] = []
    for (const [index, { dispatch, from }] of targets.entries()) {
      // The journal read awaited: the Dispatch may have settled, or the worker moved on.
      const current = db.getDispatchContextById(dispatch.id)
      if (
        (current?.status !== 'pending' && current?.status !== 'dispatched') ||
        current.assignee_handle !== dispatch.assignee_handle ||
        (!turnFailure && movedOnSince(db, dispatch.id, seen[index]))
      ) {
        continue
      }
      if (
        ended &&
        restart &&
        startedEarlier(dispatch.id) &&
        // A newer run since the failure is not the one proven exited.
        restart.settledRun(request.sessionId) === failedRun &&
        restart.idleNow(request.sessionId)
      ) {
        observeWorkerEnd(
          db,
          restart.runtimeId,
          dispatch,
          {
            fence: `restart-failed:${request.sessionId}`,
            from,
            error: text,
            options: { workerProcessExited: true, terminationReason: 'exited' },
            processExited: true,
            gone: {
              reason: 'exited',
              cause: `its agent couldn't restart: ${text}`,
              lastOutput: undefined
            }
          },
          deps
        )
        continue
      }
      const report = (target: WorkerTurnStopDispatch) =>
        observeWorker(
          db,
          target,
          {
            presence: 'at-rest',
            fence: `${REQUEST_FENCE}${request.sessionId}:${request.kind}:${request.id}`,
            legacyStopKey: `request:${request.kind}:${request.id}`,
            legacyReportId: escalationId(dispatch.id, request),
            // The limit was the worker's last news and Orca still continues it: no news. Safe for any
            // turn because coordinator mail waits behind a usage-limited turn (readFailedTurnHold).
            ...(limit?.continues && lastReportWasUsageLimit(db, dispatch, from)
              ? { unreported: true as const }
              : {}),
            rest: { from, reason: 'errored', lastOutput: undefined, requestError }
          },
          deps
        )
      if (turnFailure) {
        settlements.push(
          settleCurrentChatWorkerTurn(
            db,
            request,
            { kind: 'local', dispatch: current },
            { ...turnFailure, from },
            deps,
            () => {
              const active = chatWorkerDispatches(request.sessionId, db).find(
                (candidate) => candidate.dispatch.id === dispatch.id && candidate.from === from
              )
              return active && { kind: 'local', dispatch: active.dispatch }
            },
            report
          )
        )
        continue
      }
      report({ kind: 'local', dispatch })
      if (limit?.continues) {
        deps.usageLimitStall?.arm(dispatch.id)
      }
    }
    await Promise.all(settlements)
  } catch (error) {
    console.warn('[orchestration] chat worker error escalation failed', request.sessionId, error)
  }
}
