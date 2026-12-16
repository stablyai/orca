import { requestBrowserFocus } from '@/components/browser-pane/host-guest/input/browser-focus'
import { findVisibleBrowserLinkTarget } from './visible-browser-link-target'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { resolveLinkOpenSidePlacement } from '../../links/placement/adjacent-link-open-group'
import type { AppState } from '@/store/types'
import type { CreateBrowserTabOptions } from '@/store/slices/browser/browser-slice-contract'
import type { TabSplitTarget } from '@/store/slices/tabs/tabs-slice-contract'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { OpenWorkspaceBrowserTabRequest } from '../workspace/workspace-browser-tab-open'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { opensLinksAsTab } from '../../../../../shared/browser/navigation/browser-link-opening-settings'

export type HttpLinkBrowserPlacement = { targetGroupId: string } | { split: TabSplitTarget }

export type HttpLinkBrowserTabState = Partial<
  Pick<AppState, 'layoutByWorktree' | 'activeGroupIdByWorktree' | 'activeView' | 'setActiveView'>
> & {
  groupsByWorktree?: Record<string, readonly Pick<TabGroup, 'id' | 'activeTabId'>[]>
  unifiedTabsByWorktree?: Record<
    string,
    readonly (Pick<Tab, 'id'> & Partial<Pick<Tab, 'contentType' | 'groupId' | 'lastFocusedAt'>>)[]
  >
  settings?: Partial<
    Pick<GlobalSettings, 'openLinksInAppInBackground' | 'openLinksInAppPlacement'>
  > | null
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
  const inSourceGroup = opensLinksAsTab(state.settings)
  const visibleBrowser = inSourceGroup ? undefined : findVisibleBrowserLinkTarget(state, worktreeId)
  if (visibleBrowser) {
    return visibleBrowser
  }
  const placement = resolveLinkOpenSidePlacement({
    layout: state.layoutByWorktree?.[worktreeId],
    groups: state.groupsByWorktree?.[worktreeId] ?? [],
    sourceGroupId: state.activeGroupIdByWorktree?.[worktreeId],
    inSourceGroup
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

/** Brings the workspace's tabs on screen unless the tab opens in the background: by the setting when
 *  not `foreground`, or because `canReveal` says the person moved on while the link waited. */
export function prepareRemoteHttpLinkTab(
  state: Omit<HttpLinkBrowserTabState, 'createBrowserTab'>,
  worktreeId: string,
  foreground = false,
  canReveal?: () => boolean
): HttpLinkBrowserRequestFields {
  const placement = resolveHttpLinkBrowserPlacement(state, worktreeId)
  if (canReveal?.() === false || (!foreground && isHttpLinkBackgroundOpen(state))) {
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
