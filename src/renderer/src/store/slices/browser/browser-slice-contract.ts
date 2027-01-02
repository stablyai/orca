import type { RuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import type {
  BrowserHistoryEdit,
  RemovedBrowserHistory
} from '#shared/workspace-session/browser-history-edit'
import type { BrowserPageLoadingOwner } from '@/lib/browser/browser-page-loading-ownership'
import type { ManagedBrowserProfileOwner } from '#shared/browser/profiles/browser-profile-scope'

/** What a new tab opens on; a partition only when it must not be derived from the profile. */
export type NewBrowserTabProfile = { sessionProfileId: string | null; sessionPartition?: string }
import type { AppState } from '../../types'
import type {
  BrowserCertificateFailure,
  BrowserCookieImportResult,
  BrowserCookieImportSummary,
  BrowserHistoryEntry,
  BrowserLoadError,
  BrowserPage,
  BrowserPageDocLocation,
  BrowserSessionProfile,
  BrowserSessionProfileChange,
  BrowserViewportPresetId,
  BrowserWorkspace
} from '#shared/browser/workspaces/browser-workspace-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { WorkspaceDocHistoryEntry } from '#shared/workspace-session/workspace-doc-history'
import type { BrowserPageAnnotation } from '#shared/browser/element-grab/browser-grab-types'
import type {
  BrowserPageConversionLeg,
  BrowserPageConversionTarget
} from './pages/browser-page-conversion'
import type { RecentlyClosedTabPosition } from '../tabs/recently-closed-tab-position'
import type {
  ClientHostedBrowserCloseIntentsByEnvironment,
  PendingClientHostedBrowserClose
} from '@/runtime/browser/closing/client-hosted-browser-close-intents'
import type { WorkspaceSessionHydrationOptions } from '@/lib/workspace/persistence/workspace-session-hydration-keys'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { TabSplitDirection, TabSplitTarget } from '../tabs/tabs-slice-contract'
import type { RuntimeBrowserPlacement } from '#shared/browser/client-hosting/runtime-browser-placement'

export type CreateBrowserTabOptions = {
  isCurrentRequest?: (browserTabId: string) => boolean
  /** Link-only guard, checked before records and again at the unified-tab mutation. */
  validateLinkPlacement?: (state: AppState) => void
  activate?: boolean
  browserPageId?: string
  title?: string
  sessionProfileId?: string | null
  sessionPartition?: string | null
  // Place the new tab in a specific group (e.g. "Open in Orca Browser to the Side"); defaults to the worktree's active group.
  targetGroupId?: string
  /** Creates the tab in a new split group instead of targetGroupId. */
  split?: TabSplitTarget
  /** Client-local unified tab id of the source; the new tab lands right after it when still live. */
  afterTabId?: string
  /** Shows the tab in its pane without making it the active pane or browser surface. */
  showInGroup?: boolean
  /** Verified execution host for the new wrapper; unset keeps createUnifiedTab's active-workspace fallback. */
  executionHostId?: ExecutionHostId
  // Explicit "New Tab" focuses the address bar even with a real home URL; link-opened tabs leave it unset.
  focusAddressBar?: boolean
  browserRuntimeEnvironmentId?: string | null
  /** Creates a page that shows a workspace document instead of a URL. */
  docLocation?: BrowserPageDocLocation
  /** A placeholder's own record and tab-bar id: a server names its tab by the page (layout owner). */
  namedByPage?: true
}

type CreateBrowserPageOptions = {
  activate?: boolean
  title?: string
  browserRuntimeEnvironmentId?: string | null
  /** Creates a page that shows a workspace document instead of a URL. */
  docLocation?: BrowserPageDocLocation
  /** A page id the caller allocated (a paired desktop's page); minted when absent. */
  browserPageId?: string
}

export type BrowserTabPageState = {
  title?: string
  loading?: boolean
  faviconUrl?: string | null
  canGoBack?: boolean
  canGoForward?: boolean
  /** Only in-page commits report whether the active history index stayed put. */
  replacedEntry?: boolean
  loadError?: BrowserLoadError | null
}

type SetBrowserPageUrlOptions = {
  preserveLoadError?: boolean
}

export type ClosedBrowserWorkspaceSnapshot = {
  workspace: BrowserWorkspace
  pages: BrowserPage[]
  position?: RecentlyClosedTabPosition
}

import type { BrowserInitializationPresentation } from '@/runtime/web-session-tabs-sync/tab-projection/browser-initialization-presentation'

export type RemoteBrowserPageHandle = {
  initializationPresentation?: BrowserInitializationPresentation
  environmentId: string
  remotePageId: string
  /** Profile identity confirmed by the host's current page snapshot. */
  browserProfileId?: string
  placement?: RuntimeBrowserPlacement
  /** Optimistically staged by this client; the host has not published the page yet. */
  staged?: true
  /** Predict client hosting before live placement so staging mounts the correct component without an adoption remount. */
  stagedClientHosted?: true
  /** Restored IDs are real but host presence is unproven; exempt from omission culling until first republication clears marker. */
  restoredFromSession?: true
  /** The restored page was hosted by this desktop, so it must not restore as a streamed pane. */
  restoredClientHosted?: true
  /** This desktop itself asked the server to place the page here. Set locally, kept across republishes, never read from a snapshot. */
  placedHere?: true
}

export type BrowserCookieImportExecutionResult = BrowserCookieImportResult & {
  executionHostId: ExecutionHostId
  executionHostLabel: string
  // Why: for a remote environment the import silently runs on either machine; toasts must say which.
  executionMachine: 'client' | 'remote'
  executionRemoteEnvironment: boolean
}

/** A page browsing through an SSH host keeps cookies in that host's jar, not the profile's. */
export type BrowserSshPageCookieImportRoute = {
  sshTargetId: string
  hostLabel: string
}

/** The jar a page's own import fills; Settings imports (no route) follow the Settings host instead. */
export type BrowserPageCookieImportRoute =
  | { kind: 'local' }
  | ({ kind: 'ssh' } & BrowserSshPageCookieImportRoute)
  /** A server's page this desktop hosts: its jar depends on the page's profile and network host. */
  | { kind: 'client-host'; environmentId: string; browserPageId: string; hostLabel: string }

export type BrowserSlice = {
  browserTabsByWorktree: Record<string, BrowserWorkspace[]>
  browserPagesByWorkspace: Record<string, BrowserPage[]>
  browserCertificateFailuresByPageId: Record<string, BrowserCertificateFailure>
  /** May precede the page record (client-hosted pages); main's false on guest teardown clears it. */
  browserAudiblePageIds: Record<string, true>
  /** Tab mute lives for the tab's life; each new guest of its pages is muted again. */
  browserAudioMutedTabIds: Record<string, true>
  browserAnnotationsByPageId: Record<string, BrowserPageAnnotation[]>
  browserAnnotationMarkerIdsByPageId: Record<string, string[]>
  remoteBrowserPageHandlesByPageId: Record<string, RemoteBrowserPageHandle>
  /** Persist undelivered client-page closes by environment or runtime restart restores its persisted pages. */
  clientHostedBrowserCloseIntentsByEnvironment: ClientHostedBrowserCloseIntentsByEnvironment
  recordClientHostedBrowserCloseIntents: (
    closes: readonly PendingClientHostedBrowserClose[]
  ) => void
  clearClientHostedBrowserCloseIntents: (
    environmentId: string,
    browserPageIds: readonly string[]
  ) => void
  activeBrowserTabId: string | null
  activeBrowserTabIdByWorktree: Record<string, string | null>
  recentlyClosedBrowserTabsByWorktree: Record<string, ClosedBrowserWorkspaceSnapshot[]>
  recentlyClosedBrowserPagesByWorkspace: Record<string, BrowserPage[]>
  pendingAddressBarFocusByTabId: Record<string, true>
  pendingAddressBarFocusByPageId: Record<string, true>
  createBrowserTab: (
    worktreeId: string,
    url: string,
    options?: CreateBrowserTabOptions
  ) => BrowserWorkspace
  openNewBrowserTabInActiveWorkspace: (
    groupId: string,
    splitDirection?: TabSplitDirection,
    options?: {
      isCurrentRequest?: () => boolean
      canActivateBrowser?: (browserTabId: string) => boolean
      selectWorktree?: boolean
    }
  ) => Promise<void>
  /** `profileId: null` uses the workspace default profile. */
  openBrowserProfileTabInActiveWorkspace: (
    url: string,
    profileId: string | null
  ) => Promise<boolean>
  closeBrowserTab: (
    tabId: string,
    options?: { reason?: 'cleanup'; preserveWorktreeSelection?: boolean }
  ) => void
  shutdownWorktreeBrowsers: (
    worktreeId: string,
    /** `keepPairedDesktopTabs`: Sleep here must not close a page another desktop runs. */
    options?: { preserveWorktreeSelection?: boolean; keepPairedDesktopTabs?: boolean }
  ) => void
  /** `browserTabId`: that tab's entry, not the newest (a server named this desktop's own tab). */
  reopenClosedBrowserTab: (
    worktreeId: string,
    browserTabId?: string,
    activate?: boolean
  ) => BrowserWorkspace | null
  /** Activation uses the tab's workspace unless a target is supplied; global selection
   *  moves only when that workspace is active. */
  setActiveBrowserTab: (tabId: string, targetWorktreeId?: string) => void
  createBrowserPage: (
    workspaceId: string,
    url: string,
    options?: CreateBrowserPageOptions
  ) => BrowserPage | null
  closeBrowserPage: (pageId: string) => void
  // Doc/web kinds are immutable; conversion replaces page with fresh ID in surviving workspace to keep main registries disjoint.
  convertBrowserPage: (
    pageId: string,
    target: BrowserPageConversionTarget,
    options?: { leg?: BrowserPageConversionLeg }
  ) => BrowserPage | null
  reopenClosedBrowserPage: (workspaceId: string) => BrowserPage | null
  setActiveBrowserPage: (
    workspaceId: string,
    pageId: string,
    options?: { notifyActivation?: boolean }
  ) => void
  // Focus that never yanks the user across worktrees: per-worktree slots always update, globals only when targeting the active worktree.
  focusBrowserTabInWorktree: (
    worktreeId: string,
    browserPageId: string,
    options?: { surfacePane?: boolean }
  ) => void
  consumeAddressBarFocusRequest: (pageId: string) => boolean
  updateBrowserTabPageState: (
    pageId: string,
    updates: BrowserTabPageState,
    loadingOwner?: BrowserPageLoadingOwner
  ) => void
  updateBrowserPageState: (
    pageId: string,
    updates: BrowserTabPageState,
    loadingOwner?: BrowserPageLoadingOwner
  ) => void
  setBrowserPageCertificateFailure: (
    pageId: string,
    failure: BrowserCertificateFailure | null
  ) => void
  setBrowserPageAudible: (pageId: string, audible: boolean) => void
  setBrowserTabAudioMuted: (tabId: string, muted: boolean) => void
  setBrowserTabUrl: (pageId: string, url: string) => void
  setBrowserPageUrl: (pageId: string, url: string, options?: SetBrowserPageUrlOptions) => void
  setRemoteBrowserPageHandle: (pageId: string, handle: RemoteBrowserPageHandle) => void
  removeRemoteBrowserPageHandle: (
    pageId: string,
    remotePageId?: string
  ) => RemoteBrowserPageHandle | null
  setBrowserPageViewportPreset: (
    pageId: string,
    viewportPresetId: BrowserViewportPresetId | null
  ) => void
  addBrowserPageAnnotation: (annotation: BrowserPageAnnotation) => void
  updateBrowserPageAnnotation: (
    pageId: string,
    annotationId: string,
    patch: Pick<BrowserPageAnnotation, 'comment' | 'intent' | 'imagePaths'>
  ) => void
  deleteBrowserPageAnnotation: (pageId: string, annotationId: string) => void
  clearBrowserPageAnnotations: (pageId: string) => void
  invalidateBrowserPageAnnotationGeometry: (pageId: string) => void
  removeDeliveredBrowserPageAnnotations: (
    pageId: string,
    deliveredAnnotations: readonly BrowserPageAnnotation[]
  ) => void
  hydrateBrowserSession: (
    session: WorkspaceSessionState,
    options?: WorkspaceSessionHydrationOptions
  ) => void
  switchBrowserTabProfile: (
    workspaceId: string,
    profileId: string | null,
    sessionPartition?: string | null
  ) => void
  browserSessionProfiles: BrowserSessionProfile[]
  pendingBrowserProfileLists: Partial<Record<ExecutionHostId, true>>
  browserSessionProfilesByHostId: Partial<Record<ExecutionHostId, BrowserSessionProfile[]>>
  browserSessionHostIdOverride: ExecutionHostId | null
  setBrowserSessionHostId: (hostId: ExecutionHostId) => Promise<void>
  browserSessionImportState: {
    profileId: string
    status: 'idle' | 'importing' | 'success' | 'error'
    summary: BrowserCookieImportSummary | null
    error: string | null
  } | null
  /** Loads one host's profiles; defaults to the host Browser settings is showing. */
  fetchBrowserSessionProfiles: (
    hostId?: ExecutionHostId,
    change?: BrowserSessionProfileChange
  ) => Promise<void | {
    hostId: ExecutionHostId
    environmentId: string
    pairingRevision: number | undefined
    profiles: BrowserSessionProfile[]
    executorRuntimeId?: string
  }>
  /** Creates on hostId's browser, or the Settings host's when omitted. */
  createBrowserSessionProfile: (
    scope: 'isolated' | 'imported',
    label: string,
    hostId?: ExecutionHostId
  ) => Promise<BrowserSessionProfile | null>
  deleteBrowserSessionProfile: (
    profileId: string,
    remote: RuntimeTargetPairing<{ kind: 'environment'; environmentId: string }> | null
  ) => Promise<boolean>
  /** A repo's or workspace's own local profile, at once; a placeholder until main first creates it. */
  ensureManagedBrowserSessionProfile: (
    owner: ManagedBrowserProfileOwner,
    label: string
  ) => NewBrowserTabProfile
  /** A removed repo's or workspace's own profile goes with it, whichever host ran the removal. */
  deleteManagedBrowserSessionProfile: (owner: ManagedBrowserProfileOwner) => Promise<void>
  /** Managed profiles main has not finished creating; their pages must not mount on any other partition. */
  managedBrowserProfileStatusById: Record<string, 'pending' | 'failed'>
  importCookiesToProfile: (
    profileId: string,
    pageRoute?: BrowserPageCookieImportRoute | null
  ) => Promise<BrowserCookieImportExecutionResult>
  clearBrowserSessionImportState: () => void
  detectedBrowsers: {
    family: string
    label: string
    profiles: { name: string; directory: string; account?: string }[]
    selectedProfile: string
  }[]
  detectedBrowsersLoaded: boolean
  // Record detector machine for import menus; null while settings target local host.
  detectedBrowsersHost: { machine: 'client' | 'remote'; hostLabel: string } | null
  fetchDetectedBrowsers: () => Promise<void>
  importCookiesFromBrowser: (
    profileId: string,
    browserFamily: string,
    browserProfile?: string,
    pageRoute?: BrowserPageCookieImportRoute | null,
    /** Registrable domains (e.g. "github.com") to import; omitted imports every site. */
    sites?: readonly string[],
    /** The computer the browser was listed on; a Settings import refuses the other one. */
    sourceMachine?: 'client' | 'remote'
  ) => Promise<BrowserCookieImportExecutionResult>
  /** Clears every store of one host's profile: a paired server's on both machines. `pairingRevision` is the one the person confirmed. */
  clearBrowserProfileCookies: (target: {
    hostId: ExecutionHostId
    profileId: string
    pairingRevision?: number
    /** The paired server advertises browser.profile-cookie-clear.v1. */
    serverClearsAnyProfile?: boolean
  }) => Promise<boolean>
  browserUrlHistory: BrowserHistoryEntry[]
  /** A load or route change counts one visit; a title or icon refresh (bump: false) only renames the row. */
  addBrowserHistoryEntry: (
    url: string,
    title: string,
    faviconUrl?: string | null,
    options?: { bump?: boolean }
  ) => void
  /** Merges bulk imported history rows by normalized URL, keeping the newest visit and highest count. */
  mergeBrowserHistoryEntries: (entries: readonly BrowserHistoryEntry[]) => {
    count: number
    includesUpdates: boolean
  }
  /** Returns what it removed so an Undo can put it back with its visit count. */
  removeBrowserHistoryEntry: (normalizedUrl: string) => RemovedBrowserHistory
  /** Puts removed or cleared entries back, except ones a revisit has already re-created. */
  restoreBrowserHistory: (removed: RemovedBrowserHistory, options?: { share?: boolean }) => void
  /** Follows a removal or an Undo made in another window. */
  applyBrowserHistoryEdit: (edit: BrowserHistoryEdit) => void
  workspaceDocHistory: WorkspaceDocHistoryEntry[]
  removeWorkspaceDocHistoryEntry: (docLocation: BrowserPageDocLocation) => void
  /** A visit bumps recency and count; a title-only refresh (bump: false) renames the row. */
  recordWorkspaceDocVisit: (
    docLocation: BrowserPageDocLocation,
    title: string | null,
    options?: { bump?: boolean }
  ) => void
  /** Clears pages and documents last visited at or after `since` (everything when omitted). */
  clearBrowserHistory: (since?: number) => RemovedBrowserHistory
  /** The page whose history view is open; it opens what you pick in that page. */
  browserHistoryPageId: string | null
  setBrowserHistoryPageId: (pageId: string | null) => void
  setDefaultBrowserSessionProfileId: (profileId: string | null) => Promise<void>
}
