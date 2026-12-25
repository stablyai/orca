import type { StructuredAgentSessionIdleDeath } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { chatWorkerDispatches, type ChatWorkerRunLiveness } from './chat-worker-error-escalation'
import { chatPaneKeySessionId } from '#shared/agent-session/view/structured-agent-session-projection'
import { hasOutboundCoordinatorReport } from '../../db/messages/dispatch-outbound-coordinator-report'
import {
  readWorkerPresence,
  settleWorkerRestUnreported
} from '../../db/worker-presence/worker-presence-store'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { RecordedBackgroundWait } from './chat-worker-background-fallback'
import { readUsageLimitStall } from './chat-worker-usage-limit-stall-read'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'
import { observeWorker } from './worker-presence-report'
import {
  armPendingGoneReportRetry,
  isWorkerStartOrStopUndecided,
  observeWorkerEnd
} from '../lifecycle/worker-exit-observation'

/** An unseeded wait alone says nothing about the agent the terminal host may still hold. */
export async function reportLostBackgroundWait(
  db: OrchestrationDb,
  dispatchId: string,
  wait: RecordedBackgroundWait,
  deps: WorkerTurnStopReportDeps & { readHookRow: (paneKey: string) => unknown },
  liveness?: ChatWorkerRunLiveness
): Promise<void> {
  const sessionId = wait.paneKey && chatPaneKeySessionId(wait.paneKey)
  const generation = readWorkerPresence(db, dispatchId)?.generation
  if (!wait.paneKey || !sessionId || !liveness || (await liveness(sessionId)) !== 'exited') {
    return
  }
  // A replay, another turn or a stop can supersede the wait while the host answers.
  const current = readWorkerPresence(db, dispatchId)
  if (!current?.report || current.generation !== generation || deps.readHookRow(wait.paneKey)) {
    return
  }
  const worker = chatWorkerDispatches(sessionId, db).find((w) => w.dispatch.id === dispatchId)
  if (!worker || isWorkerStartOrStopUndecided(db.getWorkerDispatch(dispatchId)?.state)) {
    return
  }
  const target = { kind: 'local' as const, dispatch: worker.dispatch }
  if (hasOutboundCoordinatorReport(db, target, wait)) {
    settleWorkerRestUnreported(db, dispatchId)
    return
  }
  const fence = `background-exit:${wait.since}`
  try {
    observeWorker(
      db,
      target,
      {
        presence: 'gone',
        fence,
        legacyStopKey: fence,
        // Commit the pending report before mail can roll it back; the Dispatch stays open.
        settle: () => undefined,
        gone: {
          from: worker.from,
          reason: 'exited',
          restartsOnMail: true,
          lastOutput: undefined,
          cause: 'its agent was gone after restart while waiting on a background task'
        }
      },
      deps
    )
  } finally {
    armPendingGoneReportRetry(db, dispatchId, deps)
  }
}

/** A chat worker's provider died with no turn running: nothing else tells its coordinator. */
export function reportChatWorkerProviderDeath(
  death: StructuredAgentSessionIdleDeath,
  deps: WorkerTurnStopReportDeps
): void {
  try {
    const db = deps.getDb()
    if (!db) {
      return
    }
    for (const { dispatch, from } of chatWorkerDispatches(death.sessionId, db)) {
      if (isWorkerStartOrStopUndecided(db.getWorkerDispatch(dispatch.id)?.state)) {
        deps.usageLimitStall?.release(dispatch.id)
        continue
      }
      // Mail starts the chat again, and its next working edge makes a later death news again.
      const stored = observeWorker(
        db,
        { kind: 'local', dispatch },
        {
          presence: 'gone',
          fence: `${death.sessionId}:${death.fence}`,
          legacyStopKey: `exit:${death.sessionId}:${death.fence}`,
          keepUsageLimitDeadline: readUsageLimitStall(db, dispatch.id) !== null,
          gone: {
            from,
            reason: 'exited',
            ...(death.reason ? { cause: death.reason } : {}),
            restartsOnMail: true,
            lastOutput: undefined
          }
        },
        deps
      )
      if (stored) {
        deps.usageLimitStall?.release(dispatch.id)
      }
    }
  } catch (error) {
    console.warn('[orchestration] chat worker exit report failed', death.sessionId, error)
  }
}

/** A person closed a running chat worker: like a closed terminal worker, its Dispatch fails and its
 *  coordinator hears that it is gone, since the worker never reports for itself. */
export function reportChatWorkerClosedByUser(
  closed: { sessionId: string; fence: number },
  runtimeId: string,
  deps: WorkerTurnStopReportDeps
): void {
  try {
    const db = deps.getDb()
    if (!db) {
      return
    }
    for (const { dispatch, from } of chatWorkerDispatches(closed.sessionId, db)) {
      observeWorkerEnd(
        db,
        runtimeId,
        dispatch,
        {
          fence: `${closed.sessionId}:${closed.fence}`,
          from,
          error: "The worker's chat was closed in Orca",
          options: { workerProcessExited: true, terminationReason: 'operator_close' },
          // A worker-stop in flight settles its own stop once its close returns.
          processExited: false,
          gone: { reason: 'lost', cause: 'it was closed in Orca', lastOutput: undefined }
        },
        deps
      )
    }
  } catch (error) {
    console.warn('[orchestration] chat worker close report failed', closed.sessionId, error)
  }
}
