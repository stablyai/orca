import type {
  RuntimeRendererSyncWindowGraph,
  RuntimeSyncWindowGraph,
  RuntimeSyncWindowGraphResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PaneAgents } from '../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { AgentMail } from '../orchestration/mailbox/agent-mail-contract'
import type { RuntimeOrchestration } from '../orchestration/runtime-orchestration-contract'
import type { SessionTabLists } from '../session-tabs/publication/session-tab-lists-contract'
import type { SidebarInputs } from '../sidebar-inputs/sidebar-inputs-contract'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import type { PtyRegistry } from '../terminal/lifecycle/pty-registry-contract'
import type { TerminalOutput } from '../terminal/output/terminal-output-contract'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { MainSurfaces } from '../terminal/surface/main-surfaces-contract'
import type { RuntimeWindow } from '../window-ownership/runtime-window-contract'
import type { SavedSessions } from '../workspaces/session-hosts/saved-sessions-contract'
import type { StartupPrompts } from '../workspaces/startup/startup-prompts-contract'
import type { WindowGraphLifecycle } from './window-graph-lifecycle'

/** Installs the graph of tabs and panes a window reports. */
export type WindowGraph = {
  readonly graphLifecycle: WindowGraphLifecycle

  installWindowGraph(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph,
    options?: {
      includeAgentSenders?: boolean
      republishedByMain?: boolean
      permanentHeadless?: boolean
    }
  ): () => RuntimeSyncWindowGraphResult | Promise<RuntimeSyncWindowGraphResult>
}

export type WindowGraphDeps = {
  mainSurfaces: MainSurfaces
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  ptyHost: PtyHost
  sessions: SavedSessions
  output: TerminalOutput
  agents: PaneAgents
  mail: AgentMail
  tabs: SessionTabLists
  startupPrompts: StartupPrompts
  sidebar: SidebarInputs
  registry: PtyRegistry
}

/** What the runtime service offers its callers from here. */
export const WINDOW_GRAPH_API = [
  'attachWindow',
  'graphLifecycle',
  'listPtyIdsForWorktree',
  'onActiveSessionChanged',
  'readActiveSessionFolder',
  'readActiveSessionId',
  'syncWindowGraph'
] as const
