import type { BrowserSessionProfileChange } from '#shared/browser/workspaces/browser-workspace-types'
import type { ClientPageList } from '../client-pages/runtime-browser-client-page'
import type { AgentBrowserBridge } from '../../../browser/agent-browser/agent-browser-bridge'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { BrowserNetworkExecutionHost } from '#shared/browser/client-hosting/browser-network-execution-host'
import type { BrowserHostLeaseRegistry } from '../../browser-host/leases/browser-host-lease-registry'
import type { RuntimeBrowserPageRegistry } from '../client-pages/runtime-browser-page-registry'
import type { BrowserHostRequestRegistry } from '../../browser-host/leases/browser-host-request-registry'
import type { BrowserBackend } from '../../../browser/browser-backend'
import type { BrowserSessionTabSelectionOptions } from '../tabs/browser-tab-create-publication'
import type { ServeBrowserTabs } from '../headless/serve-browser-tabs'
import type { BrowserTabBarEntry } from '../tabs/browser-tab-listing'
import type { BrowserPageAnnotation } from '#shared/browser/element-grab/browser-grab-types'
import type { DesktopBrowserBridgeUnroutedReason } from '#shared/browser/client-hosting/desktop-browser-bridge-protocol'

export type BrowserCommandTargetParams = {
  worktree?: string
  page?: string
  expectUrl?: string
}

export type ResolvedBrowserCommandTarget = {
  worktreeId?: string
  hostId?: ExecutionHostId
  browserPageId?: string
}

export type BrowserAnswerAdmission = (
  target: ResolvedBrowserCommandTarget
) => ResolvedBrowserCommandTarget

export type ResolvedBrowserPageWebContents = {
  browserPageId: string
  webContents: Electron.WebContents
}

type BrowserWorkspace = { id: string; hostId?: ExecutionHostId }
export type ReadBrowserWorkspace = () =>
  | BrowserWorkspace
  | undefined
  | Promise<BrowserWorkspace | undefined>

export type BrowserOwnerWindowTarget = {
  worktreeId?: string
  hostId?: ExecutionHostId
  tabId?: string
  browserPageId?: string
}

export type RuntimeBrowserCommandHost = {
  getRuntimeId(): string
  getAgentBrowserBridge(): AgentBrowserBridge | null
  ensureAgentBrowserBridge?(): Promise<AgentBrowserBridge | null>
  resolveWorkspaceSelector(selector: string): Promise<{
    id: string
    repoId?: string
    hostId?: ExecutionHostId
  }>
  resolveBrowserWorkspace(selector: string): Promise<{
    id: string
    repoId?: string
    instanceId?: string
    hostId?: ExecutionHostId
  }>
  resolveBrowserNetworkExecutionHost(worktree?: {
    id: string
    repoId?: string
    hostId?: ExecutionHostId
  }): BrowserNetworkExecutionHost | Promise<BrowserNetworkExecutionHost>
  getBrowserHostLeaseRegistry(): BrowserHostLeaseRegistry
  getBrowserHostRequestRegistry(): BrowserHostRequestRegistry
  /** True when the workspace is shared with teammates so agent tabs must stream from the host. */
  isSharedBrowserWorkspace?(readWorkspace: ReadBrowserWorkspace): Promise<boolean>
  /** The name a paired desktop registered with, for errors that must say which one. */
  getPairedDeviceName?(pairedDeviceId: string): string | null
  getRuntimeBrowserPageRegistry(): RuntimeBrowserPageRegistry
  /** Non-null while a connected, permitted desktop withholds browser control due to This-device routing. */
  getDesktopBrowserBridgeUnroutedReason?(): DesktopBrowserBridgeUnroutedReason | null
  getAuthoritativeWindowId(): number
  getAvailableAuthoritativeWindowId(): number | null
  /** The window key that owns this workspace, tab, or browser page; null if unknown or headless. */
  ownerWindowKeyForBrowserTarget?(
    target: BrowserOwnerWindowTarget
  ): string | null | Promise<string | null>
  /** Headless offscreen backend, or null where unsupported. */
  getOffscreenBrowserBackend(): BrowserBackend | null
  // Update snapshot focus or paired clients snap back to a terminal.
  markHeadlessBrowserSessionTabActive?(
    worktreeId: string | undefined,
    browserPageId: string,
    options?: BrowserSessionTabSelectionOptions
  ): Promise<void>
  notifyBrowserProfilesChanged?(change: BrowserSessionProfileChange): void
  /** A workspace's engine tabs changed; a client page's change goes through `notifyBrowserPageList`. */
  notifyHeadlessBrowserSessionTabsChanged?(worktreeId: string): void
  /** A client page changed: only the list that holds it hears (`notifyBrowserPageList`). */
  notifyBrowserPageList(page: ClientPageList): void
  /** A page's unsent notes; see readSavedBrowserPageAnnotations. */
  readBrowserPageAnnotations?(browserPageId: string): BrowserPageAnnotation[]
  /** The tab bar's browser tabs, loaded or not, from the published session snapshot. */
  readBrowserTabBar?(worktreeId: string | undefined): BrowserTabBarEntry[] | undefined
  /** One list's tab bar, read only from that list's snapshot (including a teammate's own list). */
  readBrowserTabBarForList?(list: string): BrowserTabBarEntry[]
  retireRuntimeOwnedBrowserSessionTab?(
    worktreeId: string,
    browserPageId: string
  ): boolean | void | Promise<boolean>
  hasStartableBrowserTab?(worktreeId: string | undefined): boolean | Promise<boolean>
  /** Persist/start only when no host window exists; hasStartable reads saved tabs either way. */
  serveBrowserTabs?: Pick<
    ServeBrowserTabs,
    | 'opened'
    | 'start'
    | 'hasStartable'
    | 'openThenStart'
    | 'isStarting'
    | 'savedWorktreeOf'
    | 'profileChanged'
    | 'pagesInProfile'
    | 'savedProfileIds'
  > &
    Partial<Pick<ServeBrowserTabs, 'canWriteClientPageTab'>>
}
