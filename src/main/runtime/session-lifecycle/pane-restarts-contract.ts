import type { AgentResume } from '../agent-session/lifecycle/agent-resume-contract'
import type { PaneAgents } from '../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { RuntimeOrchestration } from '../orchestration/runtime-orchestration-contract'
import type { WorkerRecovery } from '../orchestration/workers/worker-recovery-contract'
import type { Late } from '../parts/late'
import type { SessionTabLists } from '../session-tabs/publication/session-tab-lists-contract'
import type { TerminalInput } from '../terminal/input/terminal-input-contract'
import type { MobileTerminals } from '../terminal/launch/mobile-terminals-contract'
import type { TerminalLaunches } from '../terminal/launch/terminal-launches-contract'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import type { HeadlessScreens } from '../terminal/output/headless-screens-contract'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { RestoredPaneTrigger } from '../terminal/recovery/restored-pane-start'
import type { TerminalViews } from '../terminal/view/terminal-views-contract'
import type { SavedSessions } from '../workspaces/session-hosts/saved-sessions-contract'
import type { PaneRestartAdmission } from './projection/pane-restart-admission'
import type {
  AgentPaneRestartResult,
  PaneRestartSession
} from './projection/restart-agent-pane-types'
import type { AgentPaneRestarts, RunningAgentPanes } from './projection/running-agent-panes'
import type { RestoredPanes } from './restored-panes-contract'

/** Restarts an agent in the pane it already has. */
export type PaneRestarts = {
  readonly paneRestartAdmission: PaneRestartAdmission
  readonly runningAgentPanes: RunningAgentPanes
  readonly agentPaneRestarts: AgentPaneRestarts

  restartAgentPaneInPlace(
    ptyId: string,
    session: PaneRestartSession,
    stillCurrent?: () => boolean | Promise<boolean>,
    beforeStop?: (current: RuntimePtyWorktreeRecord) => boolean
  ): Promise<AgentPaneRestartResult>
  replacedPaneStopOf(command: WindowLayoutCommand):
    | {
        replacesCodexPtyId?: string
        preKillResume?: NonNullable<RestoredPaneTrigger['preKillResume']>
      }
    | undefined
  isPaneReplacing(worktreeId: string, tabId: string, leafId: string): boolean
  /** Only a drag waits. A worker or conversation still waiting for its first report needs this tab. */
  pendingPaneMove(
    worktreeId: string,
    tabId: string,
    leafId: string,
    ptyId: string | null
  ): Promise<string | null> | undefined
  markReplacedPaneStop(command: WindowLayoutCommand, ptyId: string): (stopped: boolean) => void
  movePaneLaunchFacts(from: string, to: string, ptyId: string | null): void
}

export type PaneRestartsDeps = {
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  ptyHost: PtyHost
  sessions: SavedSessions
  screens: HeadlessScreens
  agents: PaneAgents
  views: TerminalViews
  input: TerminalInput
  tabs: SessionTabLists
  restoredPanes: RestoredPanes
  launches: TerminalLaunches
  resume: AgentResume
  mobileTerminals: MobileTerminals

  recovery: Late<
    WorkerRecovery,
    'capturePaneRestartWorker' | 'holdWorkerAcrossRestart' | 'terminalWorkerRestartResume'
  >
}

/** What the runtime service offers its callers from here. */
export const PANE_RESTARTS_API = [
  'isPaneReplacing',
  'manualPaneRestartRefusal',
  'movePaneLaunchFacts',
  'pendingPaneMove',
  'pendingPaneReplacement',
  'restartAgentPaneInPlace',
  'startWslHeldTerminalPanes'
] as const
