import { createBrowserLinkHostMatcher } from './browser-link-owner'
import { createBrowserLinkSessionMatcher } from './browser-link-session'
import { browserLinkUrlIdentity } from './browser-link-url-identity'
import { browserPageDocLocationsEqual } from '#shared/browser/workspaces/browser-page-doc-location'
import { findVisibleBrowserLinkTarget } from './visible-browser-link-target'
import { isLiveLinkOpenGroup, liveLinkOpenGroupIds } from '../../links/placement/link-open-intent'
import type { LinkOpenIntent } from '../../links/placement/link-open-intent'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '../../workspace/ownership/worktree-runtime-owner'
import { isFrameDrawnServerWorkspace } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { resolveLinkOpenSidePlacement } from '../../links/placement/adjacent-link-open-group'
import { opensLinksAsTab } from '#shared/browser/navigation/browser-link-opening-settings'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '@/store/types'
import type {
  BrowserPage,
  BrowserPageDocLocation,
  BrowserWorkspace
} from '#shared/browser/workspaces/browser-workspace-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { TabSplitTarget } from '@/store/slices/tabs/tabs-slice-contract'

export type BrowserLinkDestination = {
  worktreeId: string
  executionHostId: ExecutionHostId
  browserRuntimeEnvironmentId: string | null
  profileHostId: ExecutionHostId
  sessionProfileId: string | null
  sessionPartition: string | null
  unverifiedProfile?: true
  reuseWebsite?: boolean
  resource:
    | { kind: 'website'; url: string }
    | { kind: 'local-file'; url: string }
    | { kind: 'document'; docLocation: BrowserPageDocLocation }
}

export type BrowserOpenResult = {
  worktreeId: string
  executionHostId: ExecutionHostId
  browserWorkspaceId: string
  browserPageId: string
  unifiedTabId: string
  groupId: string
}

export type BrowserOpenOutcome =
  | { status: 'opened'; result: BrowserOpenResult }
  | { status: 'refused' | 'unsupported' | 'superseded' }
  /** `cause` names a failure the toast can show; only fixed tags, never an error's text. */
  | { status: 'failed'; cause?: 'client-create-rejected' }

export type BrowserLinkOpenContext = {
  linkIntent: LinkOpenIntent | null
  isCurrentRequest?: () => boolean
  canReveal?: () => boolean
  onBeforeReveal?: () => void
  /** An explicit browser choice presents the tab even when ordinary links open in background. */
  foreground?: boolean
  /** Setup pages may reopen an existing tab with the same URL and browser profile. */
  reuseWebsite?: boolean
  /** Wait for the initial remote navigation while the caller still owns the open. */
  initialNavigationSignal?: AbortSignal
}

function createBrowserLinkPageMatcher(
  state: AppState,
  destination: BrowserLinkDestination
): (workspace: BrowserWorkspace, page: BrowserPage) => boolean {
  if (destination.unverifiedProfile) {
    return () => false
  }
  const matchesSession = createBrowserLinkSessionMatcher(
    state,
    destination.profileHostId,
    destination.sessionProfileId,
    destination.sessionPartition
  )
  const inferredRuntimeId =
    runtimeEnvironmentIdOrLocalUnlessTwin(state, destination.worktreeId) ?? null
  const resource = destination.resource
  const urlIdentity = resource.kind === 'website' ? browserLinkUrlIdentity(resource.url) : null
  return (workspace, page) => {
    if (page.workspaceId !== workspace.id || page.worktreeId !== destination.worktreeId) {
      return false
    }
    const handle = state.remoteBrowserPageHandlesByPageId[page.id]
    if (handle?.staged || handle?.restoredFromSession) {
      return false
    }
    const runtimeId =
      handle?.environmentId ??
      (page.browserRuntimeEnvironmentId === undefined
        ? inferredRuntimeId
        : page.browserRuntimeEnvironmentId)
    if (runtimeId !== destination.browserRuntimeEnvironmentId) {
      return false
    }
    // Frames never refresh a hidden streamed page's address, so it can have moved on.
    if (
      runtimeId &&
      handle?.placement?.kind !== 'client' &&
      isFrameDrawnServerWorkspace(runtimeId, destination.worktreeId)
    ) {
      return false
    }
    // Mirrored workspace metadata cannot prove which login the host's page actually uses.
    if (
      runtimeId
        ? handle?.browserProfileId !== (destination.sessionProfileId ?? 'default')
        : !matchesSession(workspace)
    ) {
      return false
    }
    if (resource.kind === 'document') {
      return browserPageDocLocationsEqual(page.docLocation ?? null, resource.docLocation)
    }
    if (page.docLocation || (destination.reuseWebsite && page.loadError)) {
      return false
    }
    return resource.kind === 'local-file'
      ? page.url === resource.url
      : urlIdentity !== null && browserLinkUrlIdentity(page.url) === urlIdentity
  }
}

export function browserLinkPageMatches(
  state: AppState,
  destination: BrowserLinkDestination,
  workspace: BrowserWorkspace,
  page: BrowserPage
): boolean {
  return createBrowserLinkPageMatcher(state, destination)(workspace, page)
}

export function browserOpenResultForPage(
  state: AppState,
  destination: Pick<BrowserLinkDestination, 'worktreeId' | 'executionHostId'>,
  workspaceId: string,
  pageId: string
): BrowserOpenResult | null {
  const { worktreeId, executionHostId } = destination
  const matchesHost = createBrowserLinkHostMatcher(state, worktreeId, executionHostId)
  const wrapper = (state.unifiedTabsByWorktree[destination.worktreeId] ?? []).find(
    (tab) =>
      tab.contentType === 'browser' &&
      tab.entityId === workspaceId &&
      matchesHost(tab.executionHostId)
  )
  const workspace = (state.browserTabsByWorktree[destination.worktreeId] ?? []).find(
    (tab) => tab.id === workspaceId
  )
  const page = (state.browserPagesByWorkspace[workspaceId] ?? []).find((item) => item.id === pageId)
  if (
    !workspace ||
    !wrapper ||
    !page ||
    page.workspaceId !== workspaceId ||
    page.worktreeId !== destination.worktreeId ||
    !isLiveLinkOpenGroup(state, destination.worktreeId, wrapper.groupId)
  ) {
    return null
  }
  return {
    worktreeId: destination.worktreeId,
    executionHostId: destination.executionHostId,
    browserWorkspaceId: workspaceId,
    browserPageId: pageId,
    unifiedTabId: wrapper.id,
    groupId: wrapper.groupId
  }
}

export function currentBrowserLinkMatch(
  state: AppState,
  destination: BrowserLinkDestination,
  match: BrowserOpenResult
): BrowserOpenResult | null {
  const actual = browserOpenResultForPage(
    state,
    destination,
    match.browserWorkspaceId,
    match.browserPageId
  )
  const workspace = state.browserTabsByWorktree[destination.worktreeId]?.find(
    (item) => item.id === match.browserWorkspaceId
  )
  const page = state.browserPagesByWorkspace[match.browserWorkspaceId]?.find(
    (item) => item.id === match.browserPageId
  )
  return actual &&
    actual.groupId === match.groupId &&
    workspace &&
    page &&
    browserLinkPageMatches(state, destination, workspace, page)
    ? actual
    : null
}

function indexBrowserLinkTabs(tabs: readonly Tab[]): {
  tabsById: Map<string, Tab>
  /** A workspace shown by two tabs maps to null: neither can be reused. */
  wrappersByWorkspace: Map<string, Tab | null>
} {
  const tabsById = new Map<string, Tab>()
  const wrappersByWorkspace = new Map<string, Tab | null>()
  for (const tab of tabs) {
    tabsById.set(tab.id, tab)
    if (tab.contentType === 'browser') {
      wrappersByWorkspace.set(tab.entityId, wrappersByWorkspace.has(tab.entityId) ? null : tab)
    }
  }
  return { tabsById, wrappersByWorkspace }
}

/** The active page if it matches, else the first matching one in tab order, else the lowest id. */
function preferredMatchingPage(
  workspace: BrowserWorkspace,
  matchingPages: readonly BrowserPage[]
): BrowserPage | undefined {
  const pagesById = new Map(matchingPages.map((page) => [page.id, page]))
  return (
    (workspace.activePageId ? pagesById.get(workspace.activePageId) : undefined) ??
    workspace.pageIds?.map((id) => pagesById.get(id)).find((item) => item !== undefined) ??
    matchingPages.reduce<BrowserPage | undefined>(
      (best, item) => (!best || item.id < best.id ? item : best),
      undefined
    )
  )
}

function findTabsShowingDestination(
  state: AppState,
  destination: BrowserLinkDestination,
  params: {
    workspaces: ReadonlyMap<string, BrowserWorkspace>
    wrappersByWorkspace: ReadonlyMap<string, Tab | null>
    matchesHost: ReturnType<typeof createBrowserLinkHostMatcher>
  }
): {
  matchesByTab: Map<string, BrowserOpenResult>
  matchingGroups: Set<string>
  liveGroups: Set<string>
} {
  const { workspaces, wrappersByWorkspace, matchesHost } = params
  const matchesByTab = new Map<string, BrowserOpenResult>()
  const matchesPage = createBrowserLinkPageMatcher(state, destination)
  const matchingGroups = new Set<string>()
  const liveGroups = liveLinkOpenGroupIds(state, destination.worktreeId)
  for (const tab of wrappersByWorkspace.values()) {
    if (!tab || !matchesHost(tab.executionHostId) || !liveGroups.has(tab.groupId)) {
      continue
    }
    const workspace = workspaces.get(tab.entityId)
    if (!workspace) {
      continue
    }
    const matchingPages = (state.browserPagesByWorkspace[workspace.id] ?? []).filter((page) =>
      matchesPage(workspace, page)
    )
    const page = preferredMatchingPage(workspace, matchingPages)
    if (!page) {
      continue
    }
    matchesByTab.set(tab.id, {
      worktreeId: destination.worktreeId,
      executionHostId: destination.executionHostId,
      browserWorkspaceId: workspace.id,
      browserPageId: page.id,
      unifiedTabId: tab.id,
      groupId: tab.groupId
    })
    matchingGroups.add(tab.groupId)
  }
  return { matchesByTab, matchingGroups, liveGroups }
}

/** Where a tab goes when no open browser tab decides it: beside the link's source. */
function placeBesideLinkSource(
  state: AppState,
  worktreeId: string,
  params: {
    source: Tab | undefined
    intent: LinkOpenIntent | null
    focusedGroupId: string | undefined
    groups: readonly TabGroup[]
    liveGroups: ReadonlySet<string>
    inSourceGroup: boolean
  }
): ReturnType<typeof resolveLinkOpenSidePlacement> {
  const { source, intent, focusedGroupId, groups, liveGroups, inSourceGroup } = params
  const sourceGroupId =
    source && (source.executionHostId ?? null) === intent?.hostId && liveGroups.has(source.groupId)
      ? source.groupId
      : focusedGroupId && liveGroups.has(focusedGroupId)
        ? focusedGroupId
        : [...liveGroups][0]
  return resolveLinkOpenSidePlacement({
    layout: state.layoutByWorktree[worktreeId],
    groups,
    sourceGroupId,
    inSourceGroup
  })
}

export function selectBrowserLinkDestination(
  state: AppState,
  destination: BrowserLinkDestination,
  intent: LinkOpenIntent | null
):
  | { status: 'ready'; groupId?: string; split?: TabSplitTarget; match: BrowserOpenResult | null }
  | { status: 'refused' } {
  const { worktreeId, executionHostId } = destination
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const matchesHost = createBrowserLinkHostMatcher(state, worktreeId, executionHostId)
  if (
    intent?.targetGroupId &&
    (intent.workspaceId !== worktreeId ||
      !matchesHost(intent.hostId) ||
      !isLiveLinkOpenGroup(state, worktreeId, intent.targetGroupId))
  ) {
    return { status: 'refused' }
  }
  const reusePage =
    destination.reuseWebsite ||
    destination.resource.kind !== 'website' ||
    (destination.browserRuntimeEnvironmentId !== null && !!intent?.targetGroupId)
  if (intent?.targetGroupId && !reusePage) {
    return { status: 'ready', groupId: intent.targetGroupId, match: null }
  }
  const workspaces = new Map(
    (state.browserTabsByWorktree[worktreeId] ?? []).map((tab) => [tab.id, tab])
  )
  const { tabsById, wrappersByWorkspace } = indexBrowserLinkTabs(
    state.unifiedTabsByWorktree[worktreeId] ?? []
  )
  const { matchesByTab, matchingGroups, liveGroups } = findTabsShowingDestination(
    state,
    destination,
    { workspaces, wrappersByWorkspace, matchesHost }
  )
  let groupId = intent?.targetGroupId
  const focusedGroupId = state.activeGroupIdByWorktree[worktreeId]
  const inSourceGroup = !groupId && opensLinksAsTab(state.settings)
  if (!groupId && matchesByTab.size > 0 && (reusePage || !inSourceGroup)) {
    groupId =
      findVisibleBrowserLinkTarget(state, worktreeId, (tab) => matchesByTab.has(tab.id))
        ?.targetGroupId ??
      (focusedGroupId && matchingGroups.has(focusedGroupId) ? focusedGroupId : undefined) ??
      [...liveGroups].find((id) => matchingGroups.has(id))
  }
  if (!groupId && !inSourceGroup) {
    groupId = findVisibleBrowserLinkTarget(
      state,
      worktreeId,
      (tab) =>
        matchesHost(tab.executionHostId) && workspaces.has(tabsById.get(tab.id)?.entityId ?? '')
    )?.targetGroupId
  }
  if (!groupId) {
    const source =
      intent?.workspaceId === worktreeId && matchesHost(intent.hostId)
        ? tabsById.get(intent.sourceTabId)
        : undefined
    const placement = placeBesideLinkSource(state, worktreeId, {
      source,
      intent,
      focusedGroupId,
      groups,
      liveGroups,
      inSourceGroup
    })
    return { status: 'ready', ...placement, match: null }
  }
  const group = groups.find((item) => item.id === groupId)
  for (const id of group ? [group.activeTabId, ...group.tabOrder] : []) {
    const match = id ? matchesByTab.get(id) : undefined
    if (reusePage && match && match.groupId === groupId) {
      return { status: 'ready', groupId, match }
    }
  }
  return { status: 'ready', groupId, match: null }
}
