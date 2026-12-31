import { stripAnsiEscapeSequences } from '#shared/terminal/protocol/escape/ansi-escape-sequences'
import { toSafeDisplayLine } from '#shared/text/display-text-safety'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow, WorkerDispatchRow } from '../../db/orchestration-records'
import { observeWorker } from './worker-presence-report'
import { bounceUnreadWorkerMail } from '../reports/unread-worker-mail-bounce'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

/** What a failed start left behind, as its residual resources name it. */
function describeLeftover(residualResources: string): string | undefined {
  let entries: unknown
  try {
    entries = JSON.parse(residualResources)
  } catch {
    return undefined
  }
  const described = (Array.isArray(entries) ? entries : []).flatMap((entry) => {
    if (!entry || typeof entry !== 'object') {
      return []
    }
    const { kind, id, name }: { kind?: unknown; id?: unknown; name?: unknown } = entry
    if (typeof kind !== 'string' || typeof id !== 'string') {
      return []
    }
    if (kind !== 'worktree') {
      return [`${kind} ${id}`]
    }
    // Worktree ids are `<repo id>::<path>`.
    const path = id.slice(id.indexOf('::') + 2)
    return [typeof name === 'string' && name ? `workspace ${name} (${path})` : `workspace ${path}`]
  })
  return described.length > 0 ? described.join(', ') : undefined
}

function reusesTerminal(worker: WorkerDispatchRow): boolean {
  try {
    const options: unknown = JSON.parse(worker.start_options)
    return (
      typeof options === 'object' && options !== null && 'terminal' in options && !!options.terminal
    )
  } catch {
    return false
  }
}

/** A start that failed after its terminal opened still has output to read; a local reuse start
 *  that failed before binding never ran in the terminal it named. Federated rows never bind here. */
export function failedWorkerStartHasOutput(
  db: OrchestrationDb,
  worker: WorkerDispatchRow,
  dispatch: DispatchContextRow | undefined
): boolean {
  const unboundReuse =
    reusesTerminal(worker) &&
    !dispatch?.assignee_handle &&
    !dispatch?.assignee_orca_session_id &&
    !db.federatedDispatches.getFederatedDispatch(worker.dispatch_id)
  return Boolean(worker.agent_terminal_handle || dispatch?.assignee_handle) && !unboundReuse
}

/** A failed start leaves its task unowned, and the caller may never have read the start's receipt. */
export function reportFailedWorkerStart(
  db: OrchestrationDb,
  worker: WorkerDispatchRow,
  notify: (handle: string, messageType: string) => void,
  restartCutReason?: string,
  options?: {
    warning?: string
    /** The typed failure that kept the agent from starting; with `agentFallback`, the start may move. */
    startFailureKind?: string
    agentFallback?: WorkerTurnStopReportDeps['agentFallback']
  }
): WorkerDispatchRow {
  const dispatch = db.dispatches.getDispatchContextById(worker.dispatch_id)
  if (!dispatch || worker.state !== (restartCutReason ? 'starting' : 'failed')) {
    return worker
  }
  const warning = options?.warning
    ? toSafeDisplayLine(stripAnsiEscapeSequences(options.warning)) || undefined
    : undefined
  let result = worker
  observeWorker(
    db,
    { kind: 'local', dispatch },
    {
      presence: 'gone',
      fence: 'start',
      legacyStopKey: 'gone',
      gone: {
        from: `dispatch:${dispatch.id}`,
        reason: 'start-failed',
        cause: restartCutReason ?? worker.last_error ?? undefined,
        lastOutput: undefined,
        leftover: describeLeftover(worker.residual_resources),
        ...(warning ? { warning } : {}),
        ...(options?.startFailureKind ? { startFailureKind: options.startFailureKind } : {}),
        ...(failedWorkerStartHasOutput(db, worker, dispatch) ? {} : { neverStarted: true })
      },
      settle: () => {
        if (restartCutReason) {
          result = db.workerDispatches.failWorkerStart(dispatch.id, worker.stage, restartCutReason)
        }
        const status = restartCutReason
          ? db.dispatches.getDispatchContextById(dispatch.id)?.status
          : dispatch.status
        return status === 'failed' || status === 'circuit_broken' ? status : undefined
      }
    },
    {
      getDb: () => db,
      isWaitingForMail: () => false,
      notify,
      ...(options?.agentFallback ? { agentFallback: options.agentFallback } : {})
    }
  )
  const bounceReason = restartCutReason ?? worker.last_error ?? 'its start failed'
  bounceUnreadWorkerMail(db, dispatch.id, bounceReason, notify, 'ended')
  return result
}
