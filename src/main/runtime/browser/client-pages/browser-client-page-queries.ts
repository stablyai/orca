import { tabListOfPty, toWireWorkspaceId } from '../../session-tabs/person/person-workspace-target'
import type { TeammateTabListKey } from '../../../bots/team-share/teammate-rules'
import { activeRpcBrowserPagePicker } from '../../../browser/agent-browser/session-routing/person-pick-hold'
import { BrowserError } from '../../../browser/browser-error'
import type {
  BrowserTabInfo,
  BrowserTabListResult,
  BrowserTabShowResult,
  BrowserTabSwitchResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { publishSwitchedBrowserSessionTab } from '../tabs/browser-tab-create-publication'
import type { RuntimeBrowserClientPage } from './runtime-browser-page-registry'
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

  /** `holder`: the teammate whose own list in the workspace the caller reads (`tabListHolderOf`). */
  async browserTabList(
    params: { worktree?: string },
    holder?: TeammateTabListKey
  ): Promise<BrowserTabListResult> {
    return this.tabsOf({ worktree: params.worktree }, holder)
  }

  /** The tabs of one list: a teammate's own, a named page's own, else the host's (`tab list`). */
  private async tabsOf(
    params: { worktree?: string; page?: string },
    holder?: TeammateTabListKey
  ): Promise<BrowserTabListResult> {
    const workspaceId = params.worktree
      ? (await this.host.resolveBrowserWorkspace(params.worktree)).id
      : undefined
    const registry = this.host.getRuntimeBrowserPageRegistry()
    const named = params.page ? registry.getPage(params.page) : undefined
    const own = workspaceId && holder ? tabListOfPty({ worktreeId: workspaceId, holder }) : null
    const pages = own ? registry.pagesOf(own) : registry.pagesNamed(named, workspaceId)
    const clientPageActive = pages.some((page) => page.active)
    // A teammate's own workspace has no engine tabs: no window shows it.
    const engineTabs =
      this.engine && !own
        ? (await this.engine.list({ worktree: params.worktree })).tabs.map((tab) => ({
            ...tab,
            active: clientPageActive ? false : tab.active
          }))
        : []
    const tabs = [
      ...engineTabs,
      ...pages.map((page) => clientPageTabRow(page, this.profileFor(page.browserProfileId)))
    ]
    return { tabs: tabs.map((tab, index) => ({ ...tab, index })) }
  }

  async browserTabCurrent(
    params: { worktree?: string },
    holder?: TeammateTabListKey
  ): Promise<BrowserTabShowResult> {
    // Unscoped automation never routes to client pages.
    const listed = params.worktree ? await this.browserTabList(params, holder) : { tabs: [] }
    const clientTab = listed.tabs.find(
      (candidate) =>
        candidate.active &&
        this.host.getRuntimeBrowserPageRegistry().getPage(candidate.browserPageId)
    )
    if (clientTab) {
      return { tab: clientTab }
    }
    // A teammate's own workspace has no engine tabs.
    if (this.engine && !holder) {
      return this.engine.current(params)
    }
    throw new BrowserError('browser_no_tab', 'No browser tab open in this worktree')
  }

  async browserTabShow(params: { page: string; worktree?: string }): Promise<BrowserTabShowResult> {
    const page = this.host.getRuntimeBrowserPageRegistry().getPage(params.page)
    const worktree =
      params.worktree ?? (page ? `id:${toWireWorkspaceId(page.workspaceId)}` : undefined)
    const tab = (await this.tabsOf({ worktree, page: params.page })).tabs.find(
      (candidate) => candidate.browserPageId === params.page
    )
    if (!tab) {
      throw new BrowserError('browser_tab_not_found', `Browser page ${params.page} was not found`)
    }
    return { tab }
  }

  async browserTabSwitch(
    params: { index?: number; page?: string; worktree?: string; focus?: boolean },
    holder?: TeammateTabListKey
  ): Promise<BrowserTabSwitchResult> {
    const listed = await this.tabsOf(params, holder)
    const switched = params.page
      ? listed.tabs.findIndex((tab) => tab.browserPageId === params.page)
      : (params.index ?? -1)
    const selected = listed.tabs[switched]
    const pages = this.host.getRuntimeBrowserPageRegistry()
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

function clientPageTabRow(
  page: RuntimeBrowserClientPage,
  profile: BrowserProfileLabel
): BrowserTabInfo {
  return {
    browserPageId: page.browserPageId,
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
