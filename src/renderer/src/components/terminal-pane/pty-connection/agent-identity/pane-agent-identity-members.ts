import type { AppState } from '@/store/types'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { PaneForegroundAgentTracker } from './foreground-process/pane-foreground-agent-tracker-contract'
import type { ManagementCommandMark } from './management-command-mark'
import type { TerminalAgent } from '../../../../../../shared/agent-status/identity/terminal-agent'
import type { createTerminalCommandLifecycle } from '../../emulation/commands/terminal-command-lifecycle'

export type PaneAgentIdentity = {
  managementCommandMark: ManagementCommandMark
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
  handleCommandFinished: (bestEffortExitCode: number | null) => void
  sampleVisiblePaneForegroundAgent: (forceRoutingConfirmation?: boolean) => void
  startAcceptedInferredCommand: (agent: TerminalAgent) => void
  requestKnownWindowsShiftEnterReconfirmation: (options?: { retainPending?: boolean }) => void
  commandLifecycle: ReturnType<typeof createTerminalCommandLifecycle>
}
