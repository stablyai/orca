import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import {
  OPERATOR_CLOSE_EXIT_CAUSE,
  isUnobservedTerminalExit,
  resolveUnreportedExitCause,
  type TerminalExitCause
} from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import { exitedOnSetupSuccess } from '#shared/agent-launch/startup/setup-runner-command'
import { forgetAgyTerminalAuthority } from '../../../antigravity/credentials/agy-terminal-authority'
import { isSshOwnedPtyId } from '../../session-lifecycle/projection/runtime-owned-pty-id'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TerminalIntentionalStopKind } from '../stop/terminal-intentional-stops'
import type { ClosedPaneOfExit } from './closed-pane-of-exited-pty'
import type { PtyEndingDeps } from './pty-ending-contract'

type PtyExitReport = {
  ptyId: string
  exitCode: number
  /** The process the host says ended; absent from hosts that do not number them. */
  incarnationId?: PtyIncarnationId
  hostExitConfirmed?: boolean
  cause?: TerminalExitCause
  /** node-pty can report a real exit as -1, which its code alone cannot tell from a failed stop. */
  providerExitObserved?: boolean
  /** A window's view of the pane was showing when it ended. */
  viewShown?: boolean
  /** Its host went away (a WSL distro stopped): keep the pane to cold-restore, as after a daemon crash. */
  hostLost?: boolean
  /** With `hostLost`: only the terminal host died, so the pane can start again now. */
  hostCrashed?: boolean
  /** Its pane starts again in place because the host no longer had its process (a daemon crash). */
  paneRespawning?: boolean
}

/** One process's end, read before anything it leaves behind is cleared. */
export type PtyExit = Omit<PtyExitReport, 'cause'> & {
  pty: RuntimePtyWorktreeRecord | undefined
  /** The process as main last recorded it, or as the spawn still being registered names it. */
  candidateIncarnationId: PtyIncarnationId | null | undefined
  /** As the host reported it; absent from hosts that give none. */
  reportedCause: TerminalExitCause | undefined
  /** What the host saw. */
  observedCause: TerminalExitCause
  /** What the exit means: a stop Orca was asked for is a close, whatever the process returned. */
  cause: TerminalExitCause
  stopRequested: boolean
  processDeathCertified: boolean
  /** A relay lost its terminal without word from the remote host, where the process may live on. */
  isUnconfirmedSshExit: boolean
  /** No close, kill, lost host or repeated report explains it. */
  endedOnItsOwn: boolean
  /** The setup auto-close clause ended the shell, so the pane asked to close. */
  setupSucceeded: boolean
  lastOutput: string | undefined
  paneKeys: Set<string>
  closedPane: ClosedPaneOfExit | null
}

/** An exit matched with the stops Orca itself made. */
export type ClaimedPtyExit = PtyExit & {
  endedIncarnationId: string | null | undefined
  intentionalStops: readonly TerminalIntentionalStopKind[]
  /** A sleep keeps its wake hint, a restart's replacement takes the pane, and a lost relay may reconnect. */
  retainsPane: boolean
}

/** Takes in an exit report and spends the stop request it answers; null for a process already replaced. */
export function admitPtyExit(
  { records, ptyHost, output }: Pick<PtyEndingDeps, 'records' | 'ptyHost' | 'output'>,
  report: PtyExitReport
): PtyExit | null {
  const { ptyId, exitCode, incarnationId, hostExitConfirmed, providerExitObserved } = report
  const pty = records.ptysById.get(ptyId)
  const registering = ptyHost.ptyRegistrationClaims.get(ptyId)
  const candidateIncarnationId = registering ? registering.incarnationId : pty?.incarnationId
  if (incarnationId && candidateIncarnationId && incarnationId !== candidateIncarnationId) {
    return null
  }
  registering?.exitedIncarnations.add(incarnationId ?? candidateIncarnationId ?? null)

  // A stop's cleanup can report the exit again, after its stop request is spent.
  const knownVerdict = ptyHost.getPtyLivenessVerdict(ptyId)
  const alreadyReported =
    knownVerdict?.status === 'exited' &&
    knownVerdict.incarnationId === (pty?.incarnationId ?? undefined)
  ptyHost.invalidateInventory(ptyId, pty?.connectionId)

  // Older daemons and SSH relays report 0 for crashes and wrapper exits, so a bare code proves no cause.
  const observedCause = report.cause ?? resolveUnreportedExitCause(exitCode)
  const stopRequested = ptyHost.isPtyStopRequested(ptyId)
  const cause =
    stopRequested && !isUnobservedTerminalExit(observedCause)
      ? OPERATOR_CLOSE_EXIT_CAUSE
      : observedCause
  ptyHost.forgetPtyStopRequest(ptyId)

  const processDeathCertified =
    exitCode >= 0 || hostExitConfirmed === true || providerExitObserved === true
  // Read now: pruning the transcript empties it, and a worker's failure is told with it.
  const lastOutput = output.readPtyLastOutput(ptyId)
  forgetAgyTerminalAuthority(ptyId)
  // Collected before the launch authority retires, which deletes the receipt some panes' keys come from.
  const paneKeys = records.collectAgentStatusPaneKeysForPty(ptyId)
  const closedPane = records.ptyExitFacts.closedPane(pty, incarnationId)
  if (closedPane) {
    paneKeys.add(closedPane.paneKey)
  }
  return {
    ...report,
    pty,
    candidateIncarnationId,
    reportedCause: report.cause,
    observedCause,
    cause,
    stopRequested,
    processDeathCertified,
    isUnconfirmedSshExit:
      isSshOwnedPtyId(ptyId) &&
      pty?.connectionId != null &&
      exitCode < 0 &&
      hostExitConfirmed !== true,
    endedOnItsOwn:
      processDeathCertified && !stopRequested && report.hostLost !== true && !alreadyReported,
    setupSucceeded: exitedOnSetupSuccess(records.spawnCommandOf(ptyId), exitCode),
    lastOutput,
    paneKeys,
    closedPane
  }
}
