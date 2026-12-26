import type { RuntimeMobileSessionCreateTerminalResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AgentResume } from '../../agent-session/lifecycle/agent-resume-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { Late } from '../../parts/late'
import type { RestoredPanes } from '../../session-lifecycle/restored-panes-contract'
import type { ChatTabs } from '../../session-tabs/chat/chat-tabs-contract'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { SessionTabEdits } from '../../session-tabs/session-tab-edits-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'
import type { PtyHost } from '../lifecycle/pty-host-contract'
import type { PtyRegistry } from '../lifecycle/pty-registry-contract'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type { TerminalQueries } from '../query/terminal-queries-contract'
import type { MainSurfaces } from '../surface/main-surfaces-contract'
import type { MobileTerminalCreates } from './mobile-terminal-creates'
import type { OwnedMobileTerminals } from './owned-mobile-terminals'
import type { TerminalLaunches } from './terminal-launches-contract'

/** Creates terminals for tab lists that no window lays out. */
export type MobileTerminals = {
  createMobileSessionTerminal: MobileTerminalCreates['create']
  createRuntimeOwnedMobileSessionTerminal: OwnedMobileTerminals['create']
  ensureSurfaceForWindowTab(
    worktreeId: string,
    tabId: string
  ): RuntimeMobileSessionCreateTerminalResult | null
}

export type MobileTerminalsDeps = {
  mainSurfaces: MainSurfaces
  window: RuntimeWindow
  host: RuntimeHost
  records: TerminalRecords
  catalog: WorkspaceLookups
  ptyHost: PtyHost
  sessions: SavedSessions
  tabs: SessionTabLists
  tabEdits: SessionTabEdits
  chats: ChatTabs
  restoredPanes: RestoredPanes
  launches: TerminalLaunches
  resume: AgentResume

  registry: Late<PtyRegistry, 'registerPty'>
  queries: Late<TerminalQueries, 'renameTerminal'>
}

/** What the runtime service offers its callers from here. */
export const MOBILE_TERMINALS_API = [
  'createMobileSessionTerminal',
  'resumeAgentSessionInWorkspace',
  'settledPaneForAttach'
] as const
