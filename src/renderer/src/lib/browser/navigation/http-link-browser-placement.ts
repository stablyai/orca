import { requestBrowserFocus } from '@/components/browser-pane/host-guest/input/browser-focus'
import { findVisibleBrowserLinkTarget } from './visible-browser-link-target'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { resolveLinkOpenSidePlacement } from '../../links/placement/adjacent-link-open-group'
import {
  resolveLinkSourceGroupId,
  type LinkOpenIntent
} from '../../links/placement/link-open-intent'
import { normalizeFileLinkOpenPlacement } from '../../../../../shared/file-links/file-link-open-placement'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import type { CreateBrowserTabOptions } from '@/store/slices/browser/browser-slice-contract'
import type { TabSplitTarget } from '@/store/slices/tabs/tabs-slice-contract'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { OpenWorkspaceBrowserTabRequest } from '../workspace/workspace-browser-tab-open'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

export type HttpLinkBrowserPlacement = { targetGroupId: string } | { split: TabSplitTarget }

export type HttpLinkBrowserTabState = Partial<
  Pick<AppState, 'layoutByWorktree' | 'activeGroupIdByWorktree' | 'activeView' | 'setActiveView'>
> & {
  groupsByWorktree?: Record<string, readonly Pick<TabGroup, 'id' | 'activeTabId'>[]>
  unifiedTabsByWorktree?: Record<
    string,
    readonly (Pick<Tab, 'id'> & Partial<Pick<Tab, 'contentType' | 'groupId' | 'lastFocusedAt'>>)[]
  >
  settings?: Partial<Pick<GlobalSettings, 'openLinksInAppInBackground'>> | null
  createBrowserTab: (
    worktreeId: string,
    url: string,
    opts: Pick<CreateBrowserTabOptions, 'activate' | 'targetGroupId' | 'split'>
  ) => Pick<BrowserWorkspace, 'activePageId'> | undefined
}

export type HttpLinkBrowserRequestFields = Pick<
  OpenWorkspaceBrowserTabRequest,
  'targetGroupId' | 'split' | 'focusOnCreate' | 'selectWorktree'
>

/** Reuse the visible browser or a neighbor; only a lone occupied group needs a split. */
export function resolveHttpLinkBrowserPlacement(
  state: Omit<HttpLinkBrowserTabState, 'createBrowserTab'>,
  worktreeId: string
): HttpLinkBrowserPlacement | null {
  const visibleBrowser = findVisibleBrowserLinkTarget(state, worktreeId)
  if (visibleBrowser) {
    return visibleBrowser
  }
  const placement = resolveLinkOpenSidePlacement({
    layout: state.layoutByWorktree?.[worktreeId],
    groups: state.groupsByWorktree?.[worktreeId] ?? [],
    sourceGroupId: state.activeGroupIdByWorktree?.[worktreeId]
  })
  return placement && ('groupId' in placement ? { targetGroupId: placement.groupId } : placement)
}

export function isHttpLinkBackgroundOpen(
  state: Pick<HttpLinkBrowserTabState, 'settings'>
): boolean {
  return state.settings?.openLinksInAppInBackground === true
}

export function openLocalHttpLinkTab(
  state: HttpLinkBrowserTabState,
  worktreeId: string,
  url: string,
  placement = resolveHttpLinkBrowserPlacement(state, worktreeId),
  activate = !isHttpLinkBackgroundOpen(state)
): void {
  const tab = state.createBrowserTab(worktreeId, url, { activate, ...placement })
  if (!activate) {
    return
  }
  showWorkspaceTabs(state, worktreeId)
  focusHttpLinkPage(tab?.activePageId)
}

/** Keyboard focus follows a link's tab, so Cmd/Ctrl+W closes the link rather than its source. */
export function focusHttpLinkPage(pageId: string | null | undefined): void {
  if (pageId) {
    requestBrowserFocus({ pageId, target: 'webview' })
  }
}

export function prepareRemoteHttpLinkTab(
  state: Omit<HttpLinkBrowserTabState, 'createBrowserTab'>,
  worktreeId: string
): HttpLinkBrowserRequestFields {
  const placement = resolveHttpLinkBrowserPlacement(state, worktreeId)
  if (isHttpLinkBackgroundOpen(state)) {
    return { ...placement, focusOnCreate: false, selectWorktree: false }
  }
  showWorkspaceTabs(state, worktreeId)
  return placement ?? {}
}

/** A link clicked in Agents View lands in the workspace's tab layout, so bring that layout on screen. */
export function showWorkspaceTabs(
  state: Pick<HttpLinkBrowserTabState, 'activeView' | 'setActiveView'>,
  worktreeId: string
): void {
  if (!isFloatingWorkspaceId(worktreeId) && state.activeView !== 'terminal') {
    state.setActiveView?.('terminal')
  }
}

export function resolveBrowserLinkTargetPlacement(input: {
  state: AppState
  worktreeId: string
  intent: LinkOpenIntent | null
  resourceKind: 'website' | 'local-file' | 'document'
  matchesHost: (hostId: ExecutionHostId | null | undefined) => boolean
  tabsById: ReadonlyMap<string, Tab>
  workspaces: ReadonlyMap<string, BrowserWorkspace>
  matchesByTab: ReadonlyMap<string, unknown>
  matchingGroups: ReadonlySet<string>
  liveGroups: ReadonlySet<string>
}): { groupId?: string; split?: TabSplitTarget } {
  const {
    state,
    worktreeId,
    intent,
    resourceKind,
    matchesHost,
    tabsById,
    workspaces,
    matchesByTab,
    matchingGroups,
    liveGroups
  } = input
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const focusedGroupId = state.activeGroupIdByWorktree[worktreeId]
  const resolveSourceGroup = (): string | undefined =>
    resolveLinkSourceGroupId({
      intent,
      worktreeId,
      matchesHost,
      tabsById,
      liveGroups,
      focusedGroupId
    })
  const prefersCurrentGroup =
    resourceKind !== 'website' &&
    (intent?.placement ?? normalizeFileLinkOpenPlacement(state.settings?.fileLinkOpenPlacement)) ===
      'current-group'
  let groupId = intent?.targetGroupId
  if (!groupId && resourceKind !== 'website' && intent?.placement === 'split') {
    return (
      resolveLinkOpenSidePlacement({
        layout: state.layoutByWorktree[worktreeId],
        groups,
        sourceGroupId: resolveSourceGroup(),
        facts: new Map(
          [...matchingGroups].map((id) => [
            id,
            { hasMatchingDestination: true, showsDestinationSurface: false }
          ])
        )
      }) ?? {}
    )
  }
  if (!groupId && prefersCurrentGroup) {
    groupId = resolveSourceGroup()
  }
  if (!groupId && matchesByTab.size > 0) {
    groupId =
      findVisibleBrowserLinkTarget(state, worktreeId, (tab) => matchesByTab.has(tab.id))
        ?.targetGroupId ??
      (focusedGroupId && matchingGroups.has(focusedGroupId) ? focusedGroupId : undefined) ??
      [...liveGroups].find((id) => matchingGroups.has(id))
  }
  if (!groupId) {
    groupId = findVisibleBrowserLinkTarget(
      state,
      worktreeId,
      (tab) =>
        matchesHost(tab.executionHostId) && workspaces.has(tabsById.get(tab.id)?.entityId ?? '')
    )?.targetGroupId
  }
  if (!groupId) {
    const placement = resolveLinkOpenSidePlacement({
      layout: state.layoutByWorktree[worktreeId],
      groups,
      sourceGroupId: resolveSourceGroup()
    })
    return placement ?? {}
  }
  return { groupId }
}
