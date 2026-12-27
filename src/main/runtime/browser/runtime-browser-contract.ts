import type { AgentBrowserBridge } from '../../browser/agent-browser/agent-browser-bridge'
import type { BrowserBackend } from '../../browser/browser-backend'
import type { BrowserTabLiveRowFields } from '../../browser/guest-lifecycle/manager/browser-tab-live-row-fields'
import type { BrowserHostLeaseRegistry } from '../browser-host/leases/browser-host-lease-registry'
import type { WindowRelayLists } from '../client/events/window-relay-guard'
import type {
  RuntimeEdgeCommandController,
  RuntimeEdgeCommandSurface
} from '../construction/runtime-edge-command-controller'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { RuntimeEvents } from '../events/runtime-events-contract'
import type { Late } from '../parts/late'
import type { MobileBrowserTabClose } from '../session-lifecycle/close/mobile-browser-tab-close'
import type { SavedBrowserTabClose } from '../session-lifecycle/close/saved-browser-tab-close'
import type { HeadlessBrowserTabRows } from '../session-lifecycle/projection/headless-browser-tab-rows'
import type { HeadlessBrowserTabReconciliation } from '../session-lifecycle/projection/reconcile-headless-mobile-session-browser-tabs'
import type { HeldPageStarts } from '../session-tabs/person/teammate-workspace-surfaces'
import type { SessionTabLists } from '../session-tabs/publication/session-tab-lists-contract'
import type { MobileBrowserTabOwnership } from '../session-tabs/restoration/mobile-browser-tab-ownership'
import type { SessionTabEdits } from '../session-tabs/session-tab-edits-contract'
import type { TerminalQueries } from '../terminal/query/terminal-queries-contract'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { RuntimeWindow } from '../window-ownership/runtime-window-contract'
import type { WorkspaceLayouts } from '../workspace-layout/workspace-layouts-contract'
import type { WorkspaceLookups } from '../workspaces/catalog/workspace-lookups-contract'
import type { WorkspaceCreations } from '../workspaces/creation/workspace-creations-contract'
import type { SavedSessions } from '../workspaces/session-hosts/saved-sessions-contract'
import type { ClientHostedBrowserPageSaves } from './client-pages/client-hosted-browser-page-saves'
import type { ClientHostedBrowserRowPublisher } from './client-pages/client-hosted-browser-row-publication'
import type { ServeBrowserTabs } from './headless/serve-browser-tabs'
import type { RuntimeBrowserHostBindings } from './installation/runtime-browser-host-bindings'

/** Browser pages, their rows, and the hosts that run them. */
export type RuntimeBrowser = {
  readonly heldPageStarts: HeldPageStarts
  readonly browserHostBindings: RuntimeBrowserHostBindings
  /** The paired desktops that host pages for this runtime, and the pages placed on them. */
  readonly hostLeases: BrowserHostLeaseRegistry
  readonly serveBrowserTabs: ServeBrowserTabs
  readonly edgeCommands: RuntimeEdgeCommandController
  readonly clientHostedBrowserRows: ClientHostedBrowserRowPublisher
  readonly clientBrowserPageSaves: ClientHostedBrowserPageSaves
  readonly headlessBrowserTabRows: HeadlessBrowserTabRows
  readonly headlessBrowserTabs: HeadlessBrowserTabReconciliation
  readonly agentBrowserBridge: AgentBrowserBridge | null
  readonly offscreenBrowserBackend: BrowserBackend | null
  readonly readBrowserTabLiveRow: (
    browserTabId: string,
    shownPageId: string | null
  ) => BrowserTabLiveRowFields
  readonly savedBrowserTabClose: SavedBrowserTabClose
  readonly mobileBrowserTabClose: MobileBrowserTabClose
  readonly mobileBrowserTabs: MobileBrowserTabOwnership

  /** Before a full publication, which carries every waiting change. */
  clearPendingBrowserMetadata(): void
  /** Publishes this list's waiting change now, before someone reads the list. */
  publishPendingBrowserMetadata(list: string): void
  cancelBrowserMetadataChanges(list: string): void
  /** What the window guard reads to tell a teammate's own workspace's PTYs, pages and tabs. */
  windowRelayLists(): WindowRelayLists
  refreshRuntimeBrowserPages(worktreeId: string): boolean
  runtimeBrowserPageIds(worktreeId: string): ReadonlySet<string>
  releaseRemovedWorktreeHostSessions(
    worktreeId: string,
    entryPoint: 'worktree-removal' | 'folder-removal' | 'project-removal'
  ): void
  ownerWindowKeyForWorkspaceKey(workspaceKey: string): string
  browserTabCreate: RuntimeEdgeCommandSurface['browserTabCreate']
  browserTabClose: RuntimeEdgeCommandSurface['browserTabClose']
}

export type RuntimeBrowserDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  sessions: SavedSessions

  layout: Late<WorkspaceLayouts, 'applyLayoutCommand'>
  tabs: Late<
    SessionTabLists,
    | 'acceptedWindowSnapshots'
    | 'emitMobileSessionTabsSnapshot'
    | 'mainRowsEpoch'
    | 'mainWritesSessionRows'
    | 'mobileSessionTabsByWorktree'
    | 'notifyMobileSessionTabsChanged'
    | 'refreshMainOwnedRows'
    | 'sessionTabsPublication'
    | 'storeMobileSessionSnapshot'
  >
  queries: Late<TerminalQueries, 'showTerminal'>
  tabEdits: Late<
    SessionTabEdits,
    | 'activateMobileSessionTab'
    | 'createdBrowserTabSelection'
    | 'markHeadlessBrowserSessionTabActive'
  >
  workspaceCreation: Late<WorkspaceCreations, 'forgetWorktreeCreate'>
}

/** What the runtime service offers its callers from here. */
export const RUNTIME_BROWSER_API = [
  'browserRpcRouting',
  'createOwnListBrowserTab',
  'describeClientHostedBrowserPage',
  'emulatorPortsWatchedBy',
  'ensureAgentBrowserBridge',
  'flushBrowserMetadataChanges',
  'getAgentBrowserBridge',
  'getBrowserRemoteViewerPages',
  'getEmulatorBridge',
  'getOffscreenBrowserBackend',
  'listClientHostedBrowserRows',
  'notifyBrowserPageList',
  'notifyBrowserProfilesChanged',
  'rehydrateClientHostedBrowserPages',
  'releaseRemovedWorktreeHostSessions',
  'republishClientHostedBrowserRows',
  'retireRuntimeOwnedBrowserSessionTab',
  'serveBrowserPageNavigated',
  'serveBrowserTabs',
  'setAgentBrowserBridge',
  'setAgentBrowserBridgeLoader',
  'setBrowserTabLiveRowReader',
  'setEmulatorBridge',
  'setEmulatorBridgeLoader',
  'setOffscreenBrowserBackend',
  'showServerPagePopupToClient',
  'windowBrowserPageChanged'
] as const
