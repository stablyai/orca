import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { AgentSessionJournalError } from '../../../../native-chat/agent-session-journal/writing/journal-write-guards'
import { resolveStructuredWorkerIdentityForSession } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import {
  buildChatWorkerRequestError,
  chatWorkerErrorEscalationId,
  isSenderOwnRejection
} from './chat-worker-error-words'
import { readChatRequestError, unrecordedChatRequestError } from './chat-request-error-read'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { observeWorker } from './worker-presence-report'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { redactFailure } from './worker-turn-stop-wording'
import {
  presenceReportId,
  sendWorkerReport,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import {
  chatWorkerRemoteAttachment,
  endsWorkerAttempt,
  settleCurrentChatWorkerTurn,
  settleRemoteChatWorkerTurnFailure
} from './worker-turn-failure-settlement'
import {
  autoContinueReportId,
  isAntigravityNotFoundTurn,
  runAntigravityNotFoundContinue
} from './chat-worker-not-found-continue'
import { readChatWorkerUsageLimitAfterSwitch } from './chat-worker-usage-limit-read'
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

const REQUEST_FENCE = 'request:'

/** Its worker began another turn, or rested after one, since the failure: other failed requests'
 *  reports aside, that is the newer news. */
function movedOnSince(db: OrchestrationDb, dispatchId: string, seen: number | undefined): boolean {
  const now = readWorkerPresence(db, dispatchId)
  return now !== null && now.generation !== seen && !now.fence?.startsWith(REQUEST_FENCE)
}

// A start that fails again with nothing new sent is the same news, however often the mailbox retries it.
const REPEATABLE_START_FAILURES = new Set(['providerStartFailed', 'startFailed', 'restartFailed'])

/** This Dispatch's latest mail to its coordinator is its escalation of this same failure kind, and the
 *  worker was sent nothing since: no new work met it. A stall reminder is no new cutoff. */
function lastReportWasSameFailure(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  from: string,
  failureKind: string
): boolean {
  const row = db.db
    .prepare(
      `SELECT id, sequence,
         CASE WHEN json_valid(payload) THEN json_extract(payload, '$.failureKind') END AS kind,
         CASE WHEN json_valid(payload) THEN json_extract(payload, '$.dispatchId') END AS dispatch
         FROM messages WHERE to_handle = ? AND from_handle = ? ORDER BY sequence DESC LIMIT 1`
    )
    .get(dispatchReportMailbox(db, dispatch), from)
  const cutoff =
    row?.kind === failureKind && row.dispatch === dispatch.id
      ? escalationSequence(db, dispatch.id, row)
      : undefined
  // A background task's wake is no new work.
  const mailSql =
    'SELECT 1 FROM messages WHERE to_handle = ? AND sequence > ? AND from_handle != ? LIMIT 1'
  return (
    cutoff !== undefined &&
    !db.db.prepare(mailSql).get(`dispatch:${dispatch.id}`, cutoff, BACKGROUND_WAKE_SENDER)
  )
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
    const remote =
      db && targets.length === 0 ? chatWorkerRemoteAttachment(request.sessionId, db) : null
    if (!db || (targets.length === 0 && !remote)) {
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
        ? await readChatWorkerUsageLimitAfterSwitch(request.sessionId, request.id)
        : null
    if (limit === 'moved') {
      return
    }
    const baseRequestError = buildChatWorkerRequestError(request, { ...error, text, detail }, limit)
    const turnFailure =
      request.kind === 'turn' &&
      request.outcome === 'failure' &&
      endsWorkerAttempt(baseRequestError)
        ? { turnKey: `${request.sessionId}:${request.id}`, requestError: baseRequestError }
        : null
    if (remote) {
      if (turnFailure) {
        await settleRemoteChatWorkerTurnFailure(db, request, remote, turnFailure, deps)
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
      if (
        !dispatchOpen() ||
        (!turnFailure && movedOnSince(db, dispatch.id, seen.get(dispatch.id)))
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
      let requestError = baseRequestError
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
                  ...baseRequestError,
                  autoContinued: true,
                  facts: { ...baseRequestError.facts, autoContinued: true }
                }
              },
              autoContinueReportId(dispatch.id),
              deps
            )
        })
        if (['continued', 'already-continued-this-turn', 'superseded'].includes(outcome)) {
          continue
        }
        if (outcome === 'budget-spent') {
          requestError = {
            ...baseRequestError,
            autoContinueExhausted: true,
            facts: { ...baseRequestError.facts, autoContinueExhausted: true }
          }
        }
        if (!dispatchCurrent()) {
          continue
        }
      }
      const repeatKind =
        kind && (limit?.continues || REPEATABLE_START_FAILURES.has(kind)) ? kind : undefined
      const report = (target: WorkerTurnStopDispatch) =>
        observeWorker(
          db,
          target,
          {
            presence: 'at-rest',
            fence: `${REQUEST_FENCE}${request.sessionId}:${request.kind}:${request.id}`,
            legacyStopKey: `request:${request.kind}:${request.id}`,
            legacyReportId: chatWorkerErrorEscalationId(dispatch.id, request),
            ...(repeatKind && lastReportWasSameFailure(db, dispatch, from, repeatKind)
              ? { unreported: true as const }
              : {}),
            rest: { from, reason: 'errored', lastOutput: undefined, requestError }
          },
          deps
        )
      if (turnFailure) {
        const current = () => {
          const hit = chatWorkerDispatches(request.sessionId, db).find(
            (c) => c.dispatch.id === dispatch.id && c.from === from
          )
          return hit && { kind: 'local' as const, dispatch: hit.dispatch }
        }
        settlements.push(
          settleCurrentChatWorkerTurn(db, request, { ...turnFailure, from }, deps, current, report)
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
