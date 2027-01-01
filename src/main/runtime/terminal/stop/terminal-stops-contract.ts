import type { SharedWorktreeSleeps } from './shared-worktree-sleeps'
import type { AgentResume } from '../../agent-session/lifecycle/agent-resume-contract'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { Late } from '../../parts/late'
import type { SessionTabClosing } from '../../session-lifecycle/close/session-tab-closing-contract'
import type { PaneRestarts } from '../../session-lifecycle/pane-restarts-contract'
import type { RestoredPanes } from '../../session-lifecycle/restored-panes-contract'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type { WorktreeRemovalPtyStop } from '../../workspaces/removal/worktree-removal-pty-stop'
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'
import type { WindowLayoutCommand } from '../layout/runtime-layout-apply'
import type { CoordinatorPaneRetirement } from '../lifecycle/coordinator-pane-retirement'
import type { PtyHost } from '../lifecycle/pty-host-contract'
import type { PtyRegistry } from '../lifecycle/pty-registry-contract'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type { MainSurfaces } from '../surface/main-surfaces-contract'
import type { WorktreeTerminalInventory } from './worktree-terminal-inventory'
import type { WorktreeTerminalStops } from './worktree-terminal-stop'

/** Stops and sleeps terminals, one or a whole workspace. */
export type TerminalStops = {
  readonly removalPtys: WorktreeRemovalPtyStop
  readonly coordinatorPanes: CoordinatorPaneRetirement
  readonly terminalInventory: WorktreeTerminalInventory

  /** Stops the terminals a layout command replaces before its write; false keeps their bindings. */
  stopLayoutCommandTerminals(command: WindowLayoutCommand, ptyIds: readonly string[]): boolean
  stopTerminalsForWorktree: WorktreeTerminalStops['stop']
  sleepTerminalsForWorktree: SharedWorktreeSleeps['sleep']
  /** Sleeps what still runs in a folder on this computer in any list, teammates' too; only for work on the folder itself. */
  sleepEveryListForWorktree(worktreeId: string): Promise<void>
  getLivePtyIdsForWorktree: WorktreeTerminalInventory['livePtyIds']
}

export type TerminalStopsDeps = {
  mainSurfaces: MainSurfaces
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  ptyHost: PtyHost
  sessions: SavedSessions
  agents: PaneAgents
  tabs: SessionTabLists
  tabClose: SessionTabClosing
  restoredPanes: RestoredPanes
  resume: AgentResume
  restarts: PaneRestarts

  registry: Late<PtyRegistry, 'refreshPtyWorktreeRecordsFromController'>
}
