import type { PtyEndingDeps } from './pty-ending-contract'
import type { ClaimedPtyExit } from './pty-exit-admission'

type ExitedTerminal = { handle: string; paneKey: string | null }

/** Marks the leaves that showed the terminal as ended; answers the handles that named it. */
export function endExitedLeaves(
  { records }: Pick<PtyEndingDeps, 'records'>,
  { ptyId, pty, exitCode, cause, closedPane }: ClaimedPtyExit
): ExitedTerminal[] {
  const ended: ExitedTerminal[] = []
  for (const leaf of records.getLeavesForPty(ptyId)) {
    records.detachedPreAllocatedLeaves.delete(ptyId)
    records.terminalIdentity.updateLeafConnected(leaf, false)
    leaf.writable = false
    leaf.lastExitCode = exitCode
    leaf.lastExitCause = cause
    leaf.lastAgentStatusObservedLive = false
    const handle = records.handleByLeafKey.get(records.getLeafKey(leaf.tabId, leaf.leafId))
    if (handle) {
      ended.push({ handle, paneKey: `${leaf.tabId}:${leaf.leafId}` })
    }
  }
  // Closing a tab removes its leaves before the exit; the PTY's own handle still names the worker (STA-4603).
  const handle = records.handleByPtyId.get(ptyId)
  if (handle && !ended.some((terminal) => terminal.handle === handle)) {
    ended.push({ handle, paneKey: closedPane?.paneKey ?? records.paneOfPty(pty).paneKey })
  }
  return ended
}

/** Tells the Dispatches working in the terminal, and the coordinators it hosted, that it ended. */
export function settleExitedDispatches(
  {
    records,
    workers,
    stops,
    views
  }: Pick<PtyEndingDeps, 'records' | 'workers' | 'stops' | 'views'>,
  exit: ClaimedPtyExit,
  terminals: readonly ExitedTerminal[]
): void {
  const { ptyId, pty, intentionalStops, retainsPane } = exit
  const isLocal = pty?.connectionId == null
  const paneRespawning = exit.paneRespawning === true
  const cause = records.ptyExitFacts.workerExitCause(
    pty,
    intentionalStops,
    exit.cause,
    exit.observedCause,
    exit.exitCode
  )
  if (!exit.isUnconfirmedSshExit) {
    for (const { handle, paneKey } of terminals) {
      workers.failActiveDispatchOnExit(handle, paneKey, cause, exit.lastOutput, {
        paneRespawning: paneRespawning && isLocal,
        hostCrashed:
          exit.hostCrashed === true &&
          isLocal &&
          !exit.stopRequested &&
          intentionalStops.length === 0,
        replacedWithResume: intentionalStops.includes('replaced-resume') && isLocal,
        processDeathCertified: exit.processDeathCertified,
        paneKept: retainsPane || paneRespawning,
        exited: { ptyId, incarnationId: exit.endedIncarnationId }
      })
    }
  }
  if (!retainsPane && !paneRespawning) {
    const permanent = new Set([...exit.paneKeys, ...terminals.map(({ paneKey }) => paneKey)])
    views.mobileDisplayModes.forgetPinnedDesktopPanes(permanent, (k) =>
      records.ptyExitFacts.paneHasSuccessorProcess(k, ptyId, exit.incarnationId)
    )
    stops.coordinatorPanes.retireExited(permanent, ptyId, exit.incarnationId)
  }
}
