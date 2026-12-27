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
  isSenderOwnRejection,
  REPEATABLE_START_FAILURES
} from './chat-worker-error-words'
import {
  lastReportWasSameFailure,
  readChatRequestFailure,
  unrecordedChatRequestError
} from './chat-request-error-read'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { observeWorker } from './worker-presence-report'
import { redactFailure } from './worker-turn-stop-wording'
import {
  sendWorkerReport,
  workerTurnStopDispatchId,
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
import { observeWorkerEnd } from '../lifecycle/worker-exit-observation'
import { workerStartOptions } from '../launch/worker-launch-observation'
import { workerSettings } from '#shared/orchestration/workers/worker-settings'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

type ChatWorkerDispatch = { dispatch: DispatchContextRow; from: string }

/** The open Dispatch this session works, as a chat assignee or as a structured worker. */
export function chatWorkerDispatches(sessionId: string, db: OrchestrationDb): ChatWorkerDispatch[] {
  const found: ChatWorkerDispatch[] = []
  if (isOrcaSessionId(sessionId)) {
    // A `/clear` successor keeps its root's address, so the Dispatch names the root.
    const address = formatOrcaSessionAddress(canonicalOrcaSessionId(sessionId))
    const dispatch = db.dispatchLookup.getActiveDispatchForTerminal(address)
    if (dispatch) {
      found.push({ dispatch, from: address })
    }
  }
  const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
  const dispatch =
    worker && db.dispatchLookup.getActiveDispatchForTerminal(worker.handle, worker.paneKey)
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

async function tryRecoverQuotaWorker(args: {
  db: OrchestrationDb
  dispatch: DispatchContextRow
  from: string
  request: StructuredAgentSessionRequestFailure
  kind: string | undefined
  text: string
  resetsAt: number | undefined
  deps: WorkerTurnStopReportDeps
}): Promise<boolean> {
  const { db, dispatch, from, request, kind, text, resetsAt, deps } = args
  if (!deps.recoverWorkerQuotaExhaustion || db.workerStops.isWorkerStopRequested(dispatch.id)) {
    return false
  }
  const workerRow = db.workerDispatches.getWorkerDispatch(dispatch.id)
  const settings = workerRow
    ? workerSettings(workerStartOptions(workerRow.start_options))
    : undefined
  const selection = settings?.runtime ?? settings?.configured ?? settings?.requested
  const sessionRecord = getStructuredAgentSessionHost()?.deps.store.getRecord(request.sessionId)
  const support = sessionRecord ? agentChatPermissionModes(sessionRecord.provider) : null
  const permissionMode =
    sessionRecord && support
      ? savedChatPermissionMode(support, sessionRecord.permissionMode)
      : undefined
  const recovery = await deps.recoverWorkerQuotaExhaustion({
    taskId: dispatch.task_id,
    dispatchId: dispatch.id,
    turnKey: `${request.sessionId}:${request.id}`,
    worktreeId: workerRow?.worktree_id ?? null,
    scopeId: dispatch.creator_orca_session_id ?? dispatch.run_id,
    interruptedAgent: request.agent,
    ...(selection?.model ? { interruptedModel: selection.model } : {}),
    ...(selection?.effort ? { interruptedEffort: selection.effort } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    failureKind: kind,
    failureText: text,
    ...(resetsAt !== undefined ? { resetsAtMs: resetsAt } : {}),
    fromHandle: from
  })
  return (
    recovery !== null &&
    recovery.kind !== 'skipped_disabled' &&
    recovery.kind !== 'skipped_non_quota'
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

/** Capture authority synchronously; notification bookkeeping never rejects a committed write. */
export async function escalateChatWorkerError(
  request: StructuredAgentSessionRequestFailure,
  deps: WorkerTurnStopReportDeps,
  restart?: ChatWorkerRestartFailure
): Promise<void> {
  // Before any await: a refusal while the lease was unreconciled or conflicted proves nothing.
  const failedRun = restart?.settledRun(request.sessionId) ?? null
  // Already aborted here is no proof of a newer turn: a turn first saved as failed never counts as started.
  const nextTurn = request.turn?.superseded.aborted ? undefined : request.turn?.superseded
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
    const remoteDispatchId = remote && workerTurnStopDispatchId(remote.target)
    const seenRemote = remoteDispatchId
      ? readWorkerPresence(db, remoteDispatchId)?.generation
      : undefined
    const failure = await readChatRequestFailure(request).catch((error: unknown) => {
      if (error instanceof AgentSessionJournalError && error.code === 'journal_closed') {
        return null
      }
      if (!request.death?.rootGone) {
        throw error
      }
      // Committed journal details can be unavailable even though the host proved this exit.
      return { error: unrecordedChatRequestError(request), quotaStop: undefined }
    })
    const error = failure?.error
    if (!error || isSenderOwnRejection(error)) {
      return
    }
    const { kind } = error
    const quotaTurn =
      kind === 'usageLimitReached' && request.kind === 'turn' && request.outcome === 'failure'
    const text = quotaTurn ? 'The worker reached its usage limit.' : redactFailure(error.text)
    const detail = !quotaTurn && error.detail ? redactFailure(error.detail) : undefined
    const notFoundCandidate = isAntigravityNotFoundTurn(request, error)
    let limit =
      kind === 'usageLimitReached' && request.kind === 'turn'
        ? await readChatWorkerUsageLimitAfterSwitch(request.sessionId, request.id)
        : null
    if (limit === 'moved') {
      return
    }
    const resetsAt = failure?.quotaStop?.resetsAt
    if (resetsAt && resetsAt <= 8.64e15 && limit?.resetsAt === undefined) {
      limit = { continues: false, ...limit, resetsAt }
    }
    const baseRequestError = buildChatWorkerRequestError(request, { ...error, text, detail }, limit)
    const retries = failure?.quotaStop?.retries
    const retry =
      quotaTurn && limit?.continues && retries?.length
        ? { sessionId: request.sessionId, ids: retries }
        : undefined
    const turnFailure =
      request.outcome === 'failure' &&
      ((request.kind === 'turn' && (quotaTurn || endsWorkerAttempt(baseRequestError))) ||
        (kind === 'hostStopped' && request.undeliveredTaskDispatchId))
        ? { turnKey: `${request.sessionId}:${request.id}`, requestError: baseRequestError }
        : null
    if (remote) {
      if (turnFailure && remoteDispatchId) {
        const movedOn = () => movedOnSince(db, remoteDispatchId, seenRemote)
        await settleRemoteChatWorkerTurnFailure(
          db,
          request,
          remote,
          turnFailure,
          deps,
          movedOn,
          retry
        )
      }
      return
    }
    // A worker an earlier Orca started that can't come back after the restart: nothing runs it, and each
    // mail would only fail the same restart again, so the Dispatch fails once and its Task can start
    // again. Unknown liveness is no proof, and a worker of this Orca, or a chat assigned a Task directly
    // (it has no worker row to say who started it), reports a rest as before.
    const startedEarlier = (dispatchId: string): boolean => {
      const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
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
        const current = db.dispatches.getDispatchContextById(dispatch.id)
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
        nextTurn?.aborted ||
        (quotaTurn && request.turn?.superseded.aborted) ||
        ((!turnFailure || quotaTurn) && movedOnSince(db, dispatch.id, seen.get(dispatch.id)))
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
      if (notFoundCandidate && !db.workerStops.isWorkerStopRequested(dispatch.id)) {
        const outcome = await runAntigravityNotFoundContinue({
          db,
          dispatch,
          request,
          isDispatchCurrent: () =>
            dispatchCurrent() && !db.workerStops.isWorkerStopRequested(dispatch.id),
          isDispatchOpen: () =>
            dispatchOpen() && !db.workerStops.isWorkerStopRequested(dispatch.id),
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
      const repeatKind = kind && (retry || REPEATABLE_START_FAILURES.has(kind)) ? kind : undefined
      const report = (target: WorkerTurnStopDispatch) =>
        observeWorker(
          db,
          target,
          {
            presence: 'at-rest',
            fence: `${REQUEST_FENCE}${request.sessionId}:${request.kind}:${request.id}`,
            legacyStopKey: `request:${request.kind}:${request.id}`,
            legacyReportId: chatWorkerErrorEscalationId(dispatch.id, request),
            ...(repeatKind && lastReportWasSameFailure(db, dispatch, from, repeatKind, retry)
              ? { unreported: true as const }
              : {}),
            rest: { from, reason: 'errored', lastOutput: undefined, requestError }
          },
          deps
        )
      if (turnFailure && !quotaTurn) {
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
      if (
        quotaTurn &&
        (await tryRecoverQuotaWorker({
          db,
          dispatch,
          from,
          request,
          kind,
          text,
          resetsAt: limit?.resetsAt,
          deps
        }))
      ) {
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
