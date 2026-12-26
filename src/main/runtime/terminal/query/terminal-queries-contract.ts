import type {
  RuntimeTerminalRead,
  RuntimeTerminalRename,
  RuntimeTerminalResolvePane,
  RuntimeTerminalShow
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { AgentResume } from '../../agent-session/lifecycle/agent-resume-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { Late } from '../../parts/late'
import type { RestoredPanes } from '../../session-lifecycle/restored-panes-contract'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLayouts } from '../../workspace-layout/workspace-layouts-contract'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type { RestoredTerminalPlacement } from '../../workspaces/persisted-surfaces/restored-terminal-placement'
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'
import type { TerminalFocus } from '../focus/terminal-focus'
import type { TerminalInput } from '../input/terminal-input-contract'
import type { TerminalLaunches } from '../launch/terminal-launches-contract'
import type { PtyHost } from '../lifecycle/pty-host-contract'
import type { PtyRegistry } from '../lifecycle/pty-registry-contract'
import type { HeadlessScreens } from '../output/headless-screens-contract'
import type { RuntimeProviderSnapshotReadOptions } from '../output/provider-snapshot-read-options'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type { MainSurfaces } from '../surface/main-surfaces-contract'
import type { RestoredHandlePanes } from '../surface/restored-handle-panes'

/** List, show, read, resolve, rename and focus terminals. */
export type TerminalQueries = {
  readonly restoredTerminals: RestoredTerminalPlacement
  readonly restoredHandlePanes: RestoredHandlePanes
  readonly terminalFocus: TerminalFocus

  resolveTerminalCwd(handle: string): Promise<string | null>
  resolveTerminalFileUriHostname(handle: string): string | null
  resolveTerminalPane(paneKey: string, expectedWorktreeId?: string): RuntimeTerminalResolvePane
  showTerminal(handle: string): Promise<RuntimeTerminalShow>
  readTerminal(
    handle: string,
    opts?: {
      cursor?: number
      limit?: number
      screen?: boolean
    },
    providerSnapshot?: RuntimeProviderSnapshotReadOptions
  ): Promise<RuntimeTerminalRead>
  renameTerminal(handle: string, title: string | null): Promise<RuntimeTerminalRename>
}

export type TerminalQueriesDeps = {
  mainSurfaces: MainSurfaces
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  ptyHost: PtyHost
  sessions: SavedSessions
  screens: HeadlessScreens
  input: TerminalInput
  layout: WorkspaceLayouts
  tabs: SessionTabLists

  restoredPanes: Late<
    RestoredPanes,
    'ensureRestoredPaneStarted' | 'paneStarter' | 'storedPaneBinding'
  >
  launches: Late<TerminalLaunches, 'createTerminal' | 'getPtyExecutionHostMetadata'>
  resume: Late<AgentResume, 'sleptAgents' | 'wakeSleptAgentHandle'>
  registry: Late<PtyRegistry, 'refreshRecordsWithInventory'>
}

/** What the runtime service offers its callers from here. */
export const TERMINAL_QUERIES_API = [
  'clientScrollback',
  'inspectTerminalProcess',
  'kittyFiles',
  'listTerminals',
  'placeUnshownLiveTerminals',
  'placeUnshownLiveTerminalsOf',
  'readTerminal',
  'refreshAuthoritativeTerminalInventory',
  'renameTerminal',
  'resolveActiveTerminal',
  'resolveTerminalCwd',
  'resolveTerminalFileUriHostname',
  'resolveTerminalPane',
  'setPaneTitle',
  'showTerminal',
  'terminalFocus',
  'terminalPaneRecovery'
] as const
