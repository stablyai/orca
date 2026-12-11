import type { OrchestrationCompatibilityEvidence } from '../../../../../../shared/orchestration/orchestration-compatibility-evidence'
import { readWorkerResumeSession } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { paneConversation } from '../../../../orchestration/workers/restart-resume/pane-runs-conversation'
import { isTerminalHandle } from '../../../../../../shared/terminal/terminal-handle-prefix'
import type { OrcaRuntimeService } from '../../../../orca-runtime'

/**
 * The handle a worker relaunched after a restart reports as. Its conversation still names the terminal
 * its brief gave it, which is gone; its env names the terminal it runs in now. Null keeps `from`.
 *
 * The caller's env decides which restart this is, so one call gets one answer: an env that still names
 * the stale handle is a surviving PTY whose handle was reissued, which only exact-incarnation recovery
 * (resolveWorkerReporterIdentity) speaks for. Here the env names a live terminal, and the Dispatch
 * bound to it must have started as `from`: a started Dispatch changes terminal only through a rebind,
 * so that is the rebind's receipt. The result is the call `--from $ORCA_TERMINAL_HANDLE` would make,
 * held to every check a live caller is.
 */
export function restartResumedCallerHandle(
  runtime: Pick<
    OrcaRuntimeService,
    | 'getLiveTerminalPaneKey'
    | 'getTerminalHandleForPaneKey'
    | 'getTerminalProcessIncarnation'
    | 'getExistingOrchestrationDb'
    | 'getAgentStatusRowsForPane'
  >,
  from: string,
  evidence: OrchestrationCompatibilityEvidence | undefined
): string | null {
  // Runs on every orchestration call: only a stale terminal handle is looked at further.
  if (
    !evidence?.paneKey ||
    !isTerminalHandle(from) ||
    runtime.getLiveTerminalPaneKey(from) !== null
  ) {
    return null
  }
  const handle = runtime.getTerminalHandleForPaneKey(evidence.paneKey)
  const paneKey = handle ? runtime.getLiveTerminalPaneKey(handle) : null
  const db = runtime.getExistingOrchestrationDb()
  if (!handle || handle === from || evidence.terminalHandle !== handle || !paneKey || !db) {
    return null
  }
  const dispatch = db.getActiveDispatchForIdentity(handle, paneKey)
  const rebound =
    dispatch?.assignee_handle === handle &&
    startedInTerminal(db.getWorkerDispatch(dispatch.id)?.effects, from) &&
    // A replacement process in the pane is not the one the rebind recorded.
    db.isDispatchProcessCurrent({
      dispatchId: dispatch.id,
      paneKey,
      processIncarnation: runtime.getTerminalProcessIncarnation(handle)
    })
  const session =
    dispatch && readWorkerResumeSession(db.getWorkerTerminalResourceByOwner(dispatch.id))
  // Only the worker's own conversation in that pane speaks for it, never another agent started there.
  return rebound &&
    session &&
    paneConversation(runtime, paneKey, session.providerSession.id) !== 'other'
    ? handle
    : null
}

/** Whether a worker start's recorded effects name this handle as its agent terminal, the one its
 *  brief was given. A rebind moves the Dispatch to another terminal and leaves this record alone. */
function startedInTerminal(effectsJson: string | undefined, handle: string): boolean {
  let effects: unknown
  try {
    effects = JSON.parse(effectsJson ?? '[]')
  } catch {
    return false
  }
  return (
    Array.isArray(effects) &&
    effects.some(
      (effect: unknown) =>
        typeof effect === 'object' &&
        effect !== null &&
        'kind' in effect &&
        'role' in effect &&
        'id' in effect &&
        effect.kind === 'terminal' &&
        effect.role === 'agent' &&
        effect.id === handle
    )
  )
}
