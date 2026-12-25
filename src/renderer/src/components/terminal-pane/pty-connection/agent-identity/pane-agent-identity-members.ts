import type { AppState } from '@/store/types'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { PaneForegroundAgentTracker } from './foreground-process/pane-foreground-agent-tracker-contract'
import type { TerminalAgent } from '../../../../../../shared/agent-status/identity/terminal-agent'
import type { createTerminalCommandLifecycle } from '../../emulation/commands/terminal-command-lifecycle'

export type PaneAgentIdentity = {
  deferredCommandFinishedStatusDrop: (() => void) | null
  visibleForegroundSamplePending: boolean
  visibleForegroundSampleSettled: boolean
  paneHasLiveHookAgentIcon: (state: AppState) => boolean
  paneExpectsLaunchAgent: (state: AppState) => boolean
  resolveExpectedLaunchTuiAgent: () => TuiAgent | null
  shouldAnswerPaneOscColorQueries: () => boolean
  paneHasKnownAgentIdentity: () => boolean
  clearStaleAgentTabTitleOnConfirmedShell: () => void
  deferredConfirmedShellReconcile: (() => void) | null
  reconcileEndedProcessIfPaneQuiet: (armedAcceptedStatusSeq: number | undefined) => void
  settleDeferredCommandFinishedStatusDrop: (options?: {
    confirmedShell?: boolean
    processExitConfirmed?: boolean
  }) => void
  isForegroundTrackingAllowed: (id: string) => boolean
  paneForegroundAgentTracker: PaneForegroundAgentTracker
  /** The pane's shell sends OSC 133;D, seen at least once. */
  shellReportsCommandEnd: boolean
  handleCommandFinished: (bestEffortExitCode: number | null) => void
  sampleVisiblePaneForegroundAgent: (forceRoutingConfirmation?: boolean) => void
  startAcceptedInferredCommand: (agent: TerminalAgent) => void
  requestKnownWindowsShiftEnterReconfirmation: (options?: { retainPending?: boolean }) => void
  commandLifecycle: ReturnType<typeof createTerminalCommandLifecycle>
}
