import { browserUnavailableError } from '../installation/runtime-browser-commands-factory'
import { toWireWorkspaceId } from '../../session-tabs/person/person-workspace-target'
import { activeRpcBrowserPagePicker } from '../../../browser/agent-browser/session-routing/person-pick-hold'
import { clientHostedPopupSwitchError } from './browser-client-page-close'
import { BrowserError } from '../../../browser/browser-error'
import type {
  BrowserTabInfo,
  BrowserTabListResult,
  BrowserTabShowResult,
  BrowserTabSwitchResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { publishSwitchedBrowserSessionTab } from '../tabs/browser-tab-create-publication'
import {
  resolveBrowserPageIdFromTabBar,
  type BrowserTabBarEntry
} from '../tabs/browser-tab-listing'
import type {
  RuntimeBrowserClientPage,
  RuntimeBrowserClientPopup
} from './runtime-browser-page-registry'
import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'

type BrowserProfileLabel = { id: string; label: string }

// Engine-free hosts still list/select desktop-hosted pages.
export type BrowserClientPageQueryHost = Pick<
  RuntimeBrowserCommandHost,
  | 'getAgentBrowserBridge'
  | 'resolveBrowserWorkspace'
  | 'getRuntimeBrowserPageRegistry'
  | 'markHeadlessBrowserSessionTabActive'
  | 'notifyHeadlessBrowserSessionTabsChanged'
  | 'notifyBrowserPageList'
  | 'readBrowserTabBar'
>

export type BrowserEngineTabs = {
  list(params: { worktree?: string }): Promise<BrowserTabListResult>
  /** Global list flags do not expose the engine's per-workspace selection. */
  current(params: { worktree?: string }): Promise<BrowserTabShowResult>
  switchTo(params: {
    page: string
    worktree?: string
    focus?: boolean
  }): Promise<BrowserTabSwitchResult>
}

/** Logical order: engine tabs, then client pages. Workspace automation prefers the active client page. */
export class BrowserClientPageQueries {
  constructor(
    private readonly host: BrowserClientPageQueryHost,
    private readonly profileFor: (browserProfileId: string) => BrowserProfileLabel,
    private readonly engine: BrowserEngineTabs | null
  ) {}

  /** A teammate's own list's rows (`withOwnTabList`): its client pages alone, no engine tab. */
  async browserOwnListTabs(list: string): Promise<BrowserTabListResult> {
    const registry = this.host.getRuntimeBrowserPageRegistry()
    const pages = registry.pagesOf(list)
    const popups = registry.popups?.forPages(pages) ?? []
    return {
      tabs: [
        ...pages.map((page) => clientPageTabRow(page, this.profileFor(page.browserProfileId))),
        ...popups.map((popup) => clientPopupTabRow(popup, this.profileFor(popup.browserProfileId)))
      ].map((tab, index) => ({ ...tab, index }))
    }
  }

  async browserTabList(params: { worktree?: string }): Promise<BrowserTabListResult> {
    return this.tabsOf({ worktree: params.worktree })
  }

  /** The tabs of one list: a named page's own, else the host's (what `tab list` shows). */
  private async tabsOf(params: {
    worktree?: string
    workspaceId?: string
    page?: string
    tabBar?: readonly BrowserTabBarEntry[]
  }): Promise<BrowserTabListResult> {
    const workspaceId =
      params.workspaceId ??
      (params.worktree ? (await this.host.resolveBrowserWorkspace(params.worktree)).id : undefined)
    const registry = this.host.getRuntimeBrowserPageRegistry()
    const named = params.page
      ? (registry.getPage(params.page) ?? registry.popups?.getOpener(params.page))
      : undefined
    const pages = registry.pagesNamed(named, workspaceId)
    const popups = registry.popups?.forPages(pages) ?? []
    const clientPageActive = pages.some((page) => page.active)
    const engineTabs = this.engine
      ? (await this.engine.list({ worktree: params.worktree })).tabs.map((tab) => ({
          ...tab,
          active: clientPageActive ? false : tab.active
        }))
      : []
    const barTabIds = tabBarUnifiedIds(
      params.tabBar ?? this.host.readBrowserTabBar?.(workspaceId) ?? []
    )
    const tabs = [
      ...engineTabs,
      ...pages.map((page) =>
        clientPageTabRow(
          page,
          this.profileFor(page.browserProfileId),
          barTabIds.get(page.browserPageId)
        )
      ),
      ...popups.map((popup) => clientPopupTabRow(popup, this.profileFor(popup.browserProfileId)))
    ]
    return { tabs: tabs.map((tab, index) => ({ ...tab, index })) }
  }

  /** Resolve a copied tab/workspace alias once and return the tab bar read when it can be reused. */
  private resolvePageAliasWithTabBar(
    page: string,
    workspaceId: string | undefined
  ): { resolvedPage: string; tabBar?: readonly BrowserTabBarEntry[] } {
    const bridge = this.host.getAgentBrowserBridge()
    const registry = this.host.getRuntimeBrowserPageRegistry()
    if (
      bridge?.getRegisteredPageWebContentsId(page, workspaceId) !== undefined ||
      registry.getPage(page) !== undefined ||
      registry.popups?.get(page) !== undefined
    ) {
      return { resolvedPage: page }
    }
    const tabBar = this.host.readBrowserTabBar?.(workspaceId) ?? []
    return {
      resolvedPage: tabBar.length ? resolveBrowserPageIdFromTabBar(tabBar, page) : page,
      tabBar
    }
  }

  async browserTabCurrent(params: { worktree?: string }): Promise<BrowserTabShowResult> {
    // Unscoped automation never routes to client pages.
    const listed = params.worktree ? await this.browserTabList(params) : { tabs: [] }
    const clientTab = listed.tabs.find(
      (candidate) =>
        candidate.active &&
        this.host.getRuntimeBrowserPageRegistry().getPage(candidate.browserPageId)
    )
    if (clientTab) {
      return { tab: clientTab }
    }
    if (this.engine) {
      return this.engine.current(params)
    }
    throw new BrowserError('browser_no_tab', 'No browser tab open in this worktree')
  }

  async browserTabShow(params: { page: string; worktree?: string }): Promise<BrowserTabShowResult> {
    const explicitWorkspaceId = params.worktree
      ? (await this.host.resolveBrowserWorkspace(params.worktree)).id
      : undefined
    const { resolvedPage, tabBar } = this.resolvePageAliasWithTabBar(
      params.page,
      explicitWorkspaceId
    )
    const registry = this.host.getRuntimeBrowserPageRegistry()
    const page = registry.getPage(resolvedPage) ?? registry.popups?.getOpener(resolvedPage)
    const workspaceId =
      explicitWorkspaceId ?? (page ? toWireWorkspaceId(page.workspaceId) : undefined)
    const worktree = params.worktree ?? (workspaceId ? `id:${workspaceId}` : undefined)
    const listedTabs = (
      await this.tabsOf({
        worktree,
        workspaceId,
        page: resolvedPage,
        tabBar:
          tabBar && (explicitWorkspaceId === undefined || explicitWorkspaceId === workspaceId)
            ? tabBar
            : undefined
      })
    ).tabs
    const tab =
      listedTabs.find((candidate) => candidate.browserPageId === resolvedPage) ??
      listedTabs.find((candidate) => candidate.unifiedTabId === params.page)
    if (!tab) {
      // A client-only list can confirm absence only for a client page in this workspace.
      if (!this.engine) {
        const localClient = page && toWireWorkspaceId(page.workspaceId) === workspaceId
        if (
          !localClient &&
          !tabBar?.some((row) => row.browserPageId === resolvedPage && row.clientHosted)
        ) {
          throw browserUnavailableError()
        }
      }
      throw new BrowserError('browser_tab_not_found', `Browser page ${params.page} was not found`)
    }
    return { tab }
  }

  async browserTabSwitch(params: {
    index?: number
    page?: string
    worktree?: string
    focus?: boolean
  }): Promise<BrowserTabSwitchResult> {
    const workspaceId = params.worktree
      ? (await this.host.resolveBrowserWorkspace(params.worktree)).id
      : undefined
    const resolved = params.page
      ? this.resolvePageAliasWithTabBar(params.page, workspaceId)
      : undefined
    const resolvedPage = resolved?.resolvedPage
    const listed = await this.tabsOf({
      worktree: params.worktree,
      workspaceId,
      page: resolvedPage,
      tabBar: resolved?.tabBar
    })
    const byPageId = resolvedPage
      ? listed.tabs.findIndex((tab) => tab.browserPageId === resolvedPage)
      : -1
    const switched = resolvedPage
      ? byPageId >= 0
        ? byPageId
        : listed.tabs.findIndex((tab) => tab.unifiedTabId === params.page)
      : (params.index ?? -1)
    const selected = listed.tabs[switched]
    const pages = this.host.getRuntimeBrowserPageRegistry()
    if (selected && pages.popups?.get(selected.browserPageId)) {
      throw clientHostedPopupSwitchError(selected.browserPageId)
    }
    const page = selected ? pages.getPage(selected.browserPageId) : undefined
    if (page) {
      pages.activatePage(page.browserPageId, page.placement, activeRpcBrowserPagePicker())
      await publishSwitchedBrowserSessionTab(this.host, {
        placementKind: 'client',
        browserPageId: page.browserPageId,
        worktreeId: page.workspaceId,
        focus: params.focus
      })
      return { switched, browserPageId: page.browserPageId }
    }
    if (!selected || !this.engine) {
      const label = params.page ? `Browser page ${params.page}` : `Tab index ${params.index}`
      throw new BrowserError(
        'browser_tab_not_found',
        `${label} out of range (0-${listed.tabs.length - 1})`
      )
    }
    const result = await this.engine.switchTo({
      page: selected.browserPageId,
      ...(params.worktree ? { worktree: params.worktree } : {}),
      ...(params.focus !== undefined ? { focus: params.focus } : {})
    })
    await yieldClientPageSelection(
      this.host,
      params.worktree ?? (selected.worktreeId ? `id:${selected.worktreeId}` : undefined)
    )
    return { switched, browserPageId: result.browserPageId }
  }
}

function tabBarUnifiedIds(entries: readonly BrowserTabBarEntry[]): Map<string, string> {
  const ids = new Map<string, string>()
  for (const entry of entries) {
    if (entry.unifiedTabId) {
      ids.set(entry.browserPageId, entry.unifiedTabId)
    }
  }
  return ids
}

function clientPageTabRow(
  page: RuntimeBrowserClientPage,
  profile: BrowserProfileLabel,
  unifiedTabId?: string
): BrowserTabInfo {
  return {
    browserPageId: page.browserPageId,
    ...(unifiedTabId ? { unifiedTabId } : {}),
    index: 0,
    url: page.url,
    title: page.title,
    active: page.active,
    loadError: null,
    certificateFailure: null,
    worktreeId: toWireWorkspaceId(page.workspaceId),
    profileId: profile.id,
    profileLabel: profile.label
  }
}

function clientPopupTabRow(
  popup: RuntimeBrowserClientPopup,
  profile: BrowserProfileLabel
): BrowserTabInfo {
  return {
    browserPageId: popup.browserPageId,
    index: 0,
    url: popup.url,
    title: popup.title,
    active: false,
    loadError: null,
    certificateFailure: null,
    worktreeId: toWireWorkspaceId(popup.workspaceId),
    profileId: profile.id,
    profileLabel: profile.label,
    openerBrowserPageId: popup.openerBrowserPageId
  }
}

/** Engine selection must clear competing client activity; unknown workspace clears all to avoid misrouting. */
export async function yieldClientPageSelection(
  host: Pick<
    BrowserClientPageQueryHost,
    'getRuntimeBrowserPageRegistry' | 'resolveBrowserWorkspace'
  >,
  worktree: string | undefined
): Promise<void> {
  const pages = host.getRuntimeBrowserPageRegistry()
  if (worktree) {
    pages.yieldSelection((await host.resolveBrowserWorkspace(worktree)).id)
    return
  }
  pages.deactivateGlobal()
  for (const workspaceId of new Set(pages.pagesOf().map((page) => page.workspaceId))) {
    pages.yieldSelection(workspaceId)
  }
}
