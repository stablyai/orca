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
  sendWorkerReport,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import {
  autoContinueReportId,
  isAntigravityNotFoundTurn,
  runAntigravityNotFoundContinue
} from './chat-worker-not-found-continue'
import { readChatWorkerUsageLimit } from './chat-worker-usage-limit-read'
import { parsePayload } from './chat-worker-usage-limit-stall-report'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { observeWorkerEnd } from '../lifecycle/worker-exit-observation'

type ChatWorkerDispatch = { dispatch: DispatchContextRow; from: string }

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

const REQUEST_FENCE = 'request:'

/** Its worker began another turn, or rested after one, since the failure: other failed requests'
 *  reports aside, that is the newer news. */
function movedOnSince(db: OrchestrationDb, dispatchId: string, seen: number | undefined): boolean {
  const now = readWorkerPresence(db, dispatchId)
  return now !== null && now.generation !== seen && !now.fence?.startsWith(REQUEST_FENCE)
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
    const targets = db ? chatWorkerDispatches(request.sessionId, db) : []
    if (!db || targets.length === 0) {
      return
    }
    // What the worker did next is the newer fact: a retry it started meanwhile is not stopped.
    const seen = new Map(
      targets.map(({ dispatch }) => [dispatch.id, readWorkerPresence(db, dispatch.id)?.generation])
    )
    const error = await readChatRequestError(request).catch((error: unknown) => {
      if (error instanceof AgentSessionJournalError && error.code === 'journal_closed') {
        return null
      }
      if (!request.death?.rootGone) {
        throw error
      }
      // Committed journal details can be unavailable even though the host proved this exit.
      return unrecordedChatRequestError(request)
    })
    if (!error || isSenderOwnRejection(error)) {
      return
    }
    const { kind } = error
    const text = redactFailure(error.text)
    const detail = error.detail && redactFailure(error.detail)
    const notFoundCandidate = isAntigravityNotFoundTurn(request, error)
    const limit =
      kind === 'usageLimitReached' && request.kind === 'turn'
        ? await readChatWorkerUsageLimit(request.sessionId, request.id)
        : null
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
    for (const { dispatch, from } of targets) {
      const dispatchOpen = () => {
        const current = db.getDispatchContextById(dispatch.id)
        return (
          (current?.status === 'pending' || current?.status === 'dispatched') &&
          current.assignee_handle === dispatch.assignee_handle
        )
      }
      const dispatchCurrent = () =>
        dispatchOpen() && !movedOnSince(db, dispatch.id, seen.get(dispatch.id))
      // The journal read awaited: the Dispatch may have settled, or the worker moved on.
      if (!dispatchCurrent()) {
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
      let autoContinueExhausted = false
      if (notFoundCandidate && !db.isWorkerStopRequested(dispatch.id)) {
        const outcome = await runAntigravityNotFoundContinue({
          db,
          dispatch,
          request,
          isDispatchCurrent: () => dispatchCurrent() && !db.isWorkerStopRequested(dispatch.id),
          isDispatchOpen: () => dispatchOpen() && !db.isWorkerStopRequested(dispatch.id),
          recordContinued: () =>
            sendWorkerReport(
              db,
              { kind: 'local', dispatch },
              {
                from,
                reason: 'errored',
                lastOutput: undefined,
                requestError: {
                  text,
                  autoContinued: true,
                  facts: {
                    sessionId: request.sessionId,
                    agent: request.agent,
                    turnOutcome: request.outcome,
                    requestId: request.id,
                    error: text,
                    autoContinued: true
                  }
                }
              },
              autoContinueReportId(dispatch.id),
              deps
            )
        })
        if (
          outcome === 'continued' ||
          outcome === 'already-continued-this-turn' ||
          outcome === 'superseded'
        ) {
          continue
        }
        autoContinueExhausted = outcome === 'budget-spent'
        if (!dispatchCurrent()) {
          continue
        }
      }
      observeWorker(
        db,
        { kind: 'local', dispatch },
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
          rest: {
            from,
            reason: 'errored',
            lastOutput: undefined,
            requestError: {
              text,
              ...(detail ? { detail } : {}),
              ...(kind ? { kind } : {}),
              ...(limit ? { usageLimit: limit } : {}),
              ...(autoContinueExhausted ? { autoContinueExhausted: true as const } : {}),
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
                ...(limit?.continues ? { orcaContinues: true } : {}),
                ...(autoContinueExhausted ? { autoContinueExhausted: true } : {})
              }
            }
          }
        },
        deps
      )
      if (limit?.continues) {
        deps.usageLimitStall?.arm(dispatch.id)
      }
    }
  } catch (error) {
    console.warn('[orchestration] chat worker error escalation failed', request.sessionId, error)
  }
}
