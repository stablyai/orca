import type { AgentResume } from '../agent-session/lifecycle/agent-resume-contract'
import type { PaneAgents } from '../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { WorkerRecovery } from '../orchestration/workers/worker-recovery-contract'
import type { Late } from '../parts/late'
import type { SessionTabLists } from '../session-tabs/publication/session-tab-lists-contract'
import type { MobileTerminals } from '../terminal/launch/mobile-terminals-contract'
import type { TerminalLaunches } from '../terminal/launch/terminal-launches-contract'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type {
  PaneStarter,
  RestoredPane,
  RestoredPaneTrigger,
  StartedPty
} from '../terminal/recovery/restored-pane-start'
import type { RuntimeWindow } from '../window-ownership/runtime-window-contract'
import type { WorkspaceLayouts } from '../workspace-layout/workspace-layouts-contract'
import type { WorkspaceLookups } from '../workspaces/catalog/workspace-lookups-contract'
import type { SavedSessions } from '../workspaces/session-hosts/saved-sessions-contract'
import type { PaneRestarts } from './pane-restarts-contract'

/** Starts the terminals of panes that came back without one. */
export type RestoredPanes = {
  readonly openedPaneStarter: PaneStarter | null

  ensureRestoredPaneStarted(
    pane: RestoredPane,
    trigger?: RestoredPaneTrigger
  ): Promise<StartedPty | null>
  /** A window tab's first start, under the same per-pane gate as every other start of the pane. */
  startPaneWith<T>(
    pane: RestoredPane,
    run: () => Promise<T>,
    ptyIdOf: (result: T) => string | null | undefined
  ): Promise<T> | null
  /** What a view attaching to the pane finds once its in-flight start settled. */
  settledPaneStart(pane: RestoredPane): Promise<{
    ptyId: string | null | undefined
    consumed: boolean
  }>
  /** Every start of a main-owned pane goes through this one per-pane starter. */
  paneStarter(): PaneStarter
  /** The pane's stored terminal; undefined while unbound, null once main no longer holds it. */
  storedPaneBinding(pane: RestoredPane): string | null | undefined
  mainHoldsSleptPane(worktreeId: string, paneKey: string): boolean
  /** Main is stopping this terminal to restart its pane: its earlier start no longer stands. */
  forgetRestoredPaneStart(ptyId: string): void
  /** Whether main's layout binds the pane to this terminal now: a view's ack names its current one. */
  isRestoredPaneBoundTo(pane: RestoredPane, ptyId: string): boolean
  ptyStillLive(ptyId: string, incarnation: string | null | undefined): boolean
  startLayoutCommandPane(
    command: WindowLayoutCommand,
    pane: RestoredPane
  ): Promise<StartedPty | null>
  notePtyEndedOnItsOwn(pty: RuntimePtyWorktreeRecord): void
}

export type RestoredPanesDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  records: TerminalRecords
  catalog: WorkspaceLookups
  ptyHost: PtyHost
  sessions: SavedSessions
  agents: PaneAgents
  layout: WorkspaceLayouts
  tabs: SessionTabLists

  launches: Late<
    TerminalLaunches,
    'resolveAgentLaunchRuntime' | 'resolveMobileSessionTerminalCommand'
  >
  resume: Late<AgentResume, 'paneOwnedResume'>
  mobileTerminals: Late<MobileTerminals, 'createRuntimeOwnedMobileSessionTerminal'>
  restarts: Late<PaneRestarts, 'replacedPaneStopOf'>
  recovery: Late<WorkerRecovery, 'terminalWorkerRestartResume'>
}

/** What the runtime service offers its callers from here. */
export const RESTORED_PANES_API = [
  'ensureRestoredPaneStarted',
  'forgetRestoredPaneStart',
  'isRestoredPaneBoundTo',
  'ptyStillLive',
  'reopenHeldTerminalPanes'
] as const
