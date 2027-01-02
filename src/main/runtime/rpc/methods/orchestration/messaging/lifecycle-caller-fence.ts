import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { isEquivalentPaneKey } from '../../../../orchestration/db/pane-key-match'

/** Refuse reports/questions from a different live orchestration party; absent/stale/foreign/scrubbed env proves nothing.
 * Accepted limit: tmux inherits its starting pane's env, so a worker in a coordinator/worker-owned tmux server is refused. */
export function assertLifecycleCallerIsNotAnotherParty(
  runtime: OrcaRuntimeService,
  args: {
    from: string
    fromPaneKey: string | undefined
    evidence: OrchestrationCompatibilityEvidence | undefined
  }
): void {
  const { evidence } = args
  // Prefer pane key because remint invalidates env handles.
  const callerHandle = evidence?.paneKey
    ? runtime.parts.records.getTerminalHandleForPaneKey(evidence.paneKey)
    : evidence?.terminalHandle
  const callerPaneKey = callerHandle
    ? runtime.parts.records.getLiveTerminalPaneKey(callerHandle)
    : null
  if (
    !callerHandle ||
    !callerPaneKey ||
    (args.fromPaneKey && isEquivalentPaneKey(callerPaneKey, args.fromPaneKey))
  ) {
    return
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const callerDispatchId = ownedDispatchId(db, callerHandle, callerPaneKey)
  // A stale from handle may hide the same worker; refuse only a different party.
  if (callerDispatchId && callerDispatchId === ownedDispatchId(db, args.from, args.fromPaneKey)) {
    return
  }
  const party = db.runs.getCurrentRunForPane(callerPaneKey)
    ? 'a Run coordinator'
    : callerDispatchId
      ? 'a Dispatch worker'
      : undefined
  if (party) {
    throw new OrchestrationError(
      'consumer_fenced',
      `This terminal is ${party} and cannot report as ${args.from}; run the command from the worker's own terminal. When running from that terminal, omit \`--from\` to use ORCA_TERMINAL_HANDLE automatically and avoid mistyped handles. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}

function ownedDispatchId(
  db: OrchestrationDb,
  handle: string,
  paneKey: string | undefined
): string | undefined {
  return (
    db.dispatchLookup.getActiveDispatchForIdentity(handle, paneKey)?.id ??
    (paneKey ? db.remoteStops.findActiveRemoteAttachmentForPane(paneKey)?.dispatch_id : undefined)
  )
}
