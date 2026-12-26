import type { RuntimeMobileSessionTabActivationResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TabPerson } from '../../bots/team-share/teammate-rules'
import type { AgentResume } from '../agent-session/lifecycle/agent-resume-contract'
import type { RuntimeBrowser } from '../browser/runtime-browser-contract'
import type { ClientTabNavigation } from '../client/navigation/client-tab-navigation'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { RuntimeEvents } from '../events/runtime-events-contract'
import type { Late } from '../parts/late'
import type { MobileSessionTabActivationOptions } from '../session-lifecycle/projection/mobile-session-tab-activation-options'
import type { RestoredPanes } from '../session-lifecycle/restored-panes-contract'
import type { MobileTerminals } from '../terminal/launch/mobile-terminals-contract'
import type { PtyHost } from '../terminal/lifecycle/pty-host-contract'
import type { TerminalQueries } from '../terminal/query/terminal-queries-contract'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { RuntimeWindow } from '../window-ownership/runtime-window-contract'
import type { WorkspaceLayouts } from '../workspace-layout/workspace-layouts-contract'
import type { WorkspaceLookups } from '../workspaces/catalog/workspace-lookups-contract'
import type { SavedSessions } from '../workspaces/session-hosts/saved-sessions-contract'
import type { StructuredChatHost } from './chat/structured-chat-host-contract'
import type { CreatedBrowserTabSelection } from './layout/created-browser-tab-selection'
import type { HeadlessTerminalActivation } from './layout/headless-terminal-activation'
import type { SessionTabLists } from './publication/session-tab-lists-contract'
import type { ClosedTabReopenHost } from './reopen/closed-tab-reopen'
import type { SessionRowTerminals } from './terminal-retirement/session-row-terminals'

/** Activate, move and reopen tabs. */
export type SessionTabEdits = {
  readonly clientTabNavigation: ClientTabNavigation
  readonly sessionRowTerminals: SessionRowTerminals
  readonly headlessTerminalActivation: HeadlessTerminalActivation
  readonly createdBrowserTabSelection: CreatedBrowserTabSelection

  notifyWorktreeFolderRenamed(repoId: string, oldWorktreeId: string, newWorktreeId: string): void
  activateMobileSessionTab(
    worktreeSelector: string,
    tabId: string,
    leafId: string | undefined,
    opts: MobileSessionTabActivationOptions
  ): Promise<RuntimeMobileSessionTabActivationResult>
  /** Of the host's list: a teammate's own list reopens its tabs where they open. */
  reopenClosedMobileSessionTab(worktreeId: string, tabId: string): void
  markHeadlessBrowserSessionTabActive: CreatedBrowserTabSelection['select']
  /** `caller`: the client that asked; only its screen follows the reopened tab. */
  closedTabReopenHost(caller?: {
    pairedDeviceId?: string
    clientKind?: 'mobile' | 'runtime'
    person: TabPerson
  }): ClosedTabReopenHost
}

export type SessionTabEditsDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  ptyHost: PtyHost
  sessions: SavedSessions
  browser: RuntimeBrowser
  layout: WorkspaceLayouts
  tabs: SessionTabLists
  queries: TerminalQueries

  chatHost: Late<StructuredChatHost, 'ensureStructuredAgentSessionHost'>
  restoredPanes: Late<RestoredPanes, 'ensureRestoredPaneStarted' | 'paneStarter'>
  resume: Late<AgentResume, 'paneOwnedResume'>
  mobileTerminals: Late<MobileTerminals, 'createMobileSessionTerminal'>
}

/** What the runtime service offers its callers from here. */
export const SESSION_TAB_EDITS_API = [
  'activateMobileSessionTab',
  'clientTabNavigation',
  'headlessPaneMoves',
  'mainLayoutLaunchTabs',
  'moveMobileSessionTab',
  'notifyWorktreeFolderRenamed',
  'reopenClosedMobileSessionTab',
  'reopenClosedSessionTab',
  'reportClientView',
  'setMobileSessionTabProps',
  'updateMobileSessionPaneLayout'
] as const
