import type { PaneAgents } from '../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { RuntimeEvents } from '../events/runtime-events-contract'
import type { SessionTabLists } from '../session-tabs/publication/session-tab-lists-contract'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { TerminalStops } from '../terminal/stop/terminal-stops-contract'
import type { RuntimeWindow } from '../window-ownership/runtime-window-contract'
import type { WorkspaceLookups } from '../workspaces/catalog/workspace-lookups-contract'
import type { RuntimeWorkspaces } from '../workspaces/runtime-workspaces-contract'
import type { SidebarFacts } from './sidebar-facts'
import type { PairedServerRowsProducer } from './workspace-rows/paired-server-rows-producer'
import type { WorkspaceRowsProducer } from './workspace-rows/workspace-rows-producer'

/** The rows and activity facts behind the sidebar; most are null with its switch off. */
export type SidebarInputs = {
  /** What main tells the sidebar; null unless ORCA_SIDEBAR_INPUTS=main. */
  readonly sidebarFacts: SidebarFacts | null
  readonly workspaceRows: WorkspaceRowsProducer | null
  /** Window ownership reads these with the switch on or off. */
  readonly ownershipRows: PairedServerRowsProducer
}

export type SidebarInputsDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  ptyHost: PtyHost
  agents: PaneAgents
  tabs: SessionTabLists
  stops: TerminalStops
  workspaces: RuntimeWorkspaces
}

/** What the runtime service offers its callers from here. */
export const SIDEBAR_INPUTS_API = [
  'collapseWriteOrder',
  'ownershipRows',
  'pairedServerRows',
  'repoIconDataUrls',
  'sidebarFacts',
  'sidebarInputsFeed',
  'workspaceRows'
] as const
