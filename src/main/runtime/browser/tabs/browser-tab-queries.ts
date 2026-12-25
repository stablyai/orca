import { clientPageTab, clientPopupTab } from './browser-tab-catalog'
import { clientHostedPopupSwitchError } from '../client-pages/browser-client-page-close'
import { activeRpcBrowserPagePicker } from '../../../browser/agent-browser/session-routing/person-pick-hold'
import type {
  BrowserTabAnnotationsResult,
  BrowserTabCurrentResult,
  BrowserTabListResult,
  BrowserTabShowResult,
  BrowserTabSwitchResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { BrowserCertificateProceedResult } from '../../../../shared/browser/workspaces/browser-workspace-types'
import {
  browserCertificateTrustController,
  browserManager
} from '../../../browser/guest-lifecycle/manager/browser-manager'
import { BrowserError } from '../../../browser/browser-error'
import { publishSwitchedBrowserSessionTab } from './browser-tab-create-publication'
import type {
  BrowserCommandTargetParams,
  BrowserAnswerAdmission,
  RuntimeBrowserCommandHost
} from '../commands/browser-command-contracts'
import type { RuntimeBrowserCommandTargets } from '../commands/browser-command-targets'
import type { RuntimeBrowserTabCatalog } from './browser-tab-catalog'
import { findListedBrowserTab, readBrowserTabAnnotations } from './browser-tab-annotations'
import { resolveBrowserPageReference } from './browser-page-alias'

export class RuntimeBrowserTabQueries {
  constructor(
    private readonly host: Pick<
      RuntimeBrowserCommandHost,
      | 'getAgentBrowserBridge'
      | 'resolveBrowserWorkspace'
      | 'getRuntimeBrowserPageRegistry'
      | 'markHeadlessBrowserSessionTabActive'
      | 'notifyHeadlessBrowserSessionTabsChanged'
      | 'notifyBrowserPageList'
      | 'readBrowserPageAnnotations'
      | 'serveBrowserTabs'
    > &
      Partial<Pick<RuntimeBrowserCommandHost, 'readBrowserTabBar' | 'resolveWorkspaceSelector'>>,
    private readonly targets: Pick<
      RuntimeBrowserCommandTargets,
      | 'requireAgentBrowserBridge'
      | 'resolveBrowserCommandTarget'
      | 'resolveBrowserWorktreeId'
      | 'notifyRendererBrowserPaneFocus'
      | 'ensureBrowserPageActive'
    >,
    private readonly catalog: Pick<
      RuntimeBrowserTabCatalog,
      | 'listLogicalBrowserTabs'
      | 'assertClientPageWorkspace'
      | 'describeBrowserTab'
      | 'describeClientHostedBrowserTab'
    >
  ) {}

  /** A teammate's own list's rows (`withOwnTabList`): its client pages alone, no engine tab. */
  async browserOwnListTabs(list: string): Promise<BrowserTabListResult> {
    const registry = this.host.getRuntimeBrowserPageRegistry()
    const pages = registry.pagesOf(list)
    const popups = registry.popups?.forPages(pages) ?? []
    return {
      tabs: [...pages.map(clientPageTab), ...popups.map(clientPopupTab)].map((tab, index) => ({
        ...tab,
        index
      }))
    }
  }

  async browserTabList(params: { worktree?: string }): Promise<BrowserTabListResult> {
    return { tabs: await this.tabsOf({ worktree: params.worktree }) }
  }

  /** The tabs of one list: a named page's own, else the host's (what `tab list` shows). */
  private async tabsOf(params: { worktree?: string; page?: string }) {
    const workspaceId = params.worktree
      ? (await this.host.resolveBrowserWorkspace(params.worktree)).id
      : undefined
    const pages = this.host.getRuntimeBrowserPageRegistry()
    const named = params.page
      ? (pages.getPage(params.page) ?? pages.popups?.getOpener(params.page))
      : undefined
    return this.catalog.listLogicalBrowserTabs(workspaceId, pages.pagesNamed(named, workspaceId))
  }

  async browserProceedCertificate(
    params: { challengeId: string } & BrowserCommandTargetParams,
    admit?: BrowserAnswerAdmission
  ): Promise<BrowserCertificateProceedResult> {
    const resolved = await this.targets.resolveBrowserCommandTarget(params)
    const target = typeof admit === 'function' ? admit(resolved) : resolved
    if (!target.browserPageId) {
      return { ok: false, reason: 'missing' }
    }
    return browserCertificateTrustController.proceed(target.browserPageId, params.challengeId)
  }

  async browserTabShow(params: { page: string; worktree?: string }): Promise<BrowserTabShowResult> {
    const page =
      (await resolveBrowserPageReference(this.host, params.page, params.worktree)) ?? params.page
    // A page still starting (a desktop-hosted one has no guest here): wait for it, then look again.
    if (this.host.serveBrowserTabs?.isStarting(page)) {
      await this.host.serveBrowserTabs.start(undefined, page)
    }
    const registry = this.host.getRuntimeBrowserPageRegistry()
    const clientTarget = registry.getPage(page) ?? registry.popups?.get(page)
    if (clientTarget) {
      await this.catalog.assertClientPageWorkspace(clientTarget, params.worktree)
      const explicitWorktreeId = params.worktree
        ? (await this.host.resolveBrowserWorkspace(params.worktree)).id
        : undefined
      return { tab: this.catalog.describeClientHostedBrowserTab(clientTarget, explicitWorktreeId) }
    }
    const target = await this.targets.resolveBrowserCommandTarget({ ...params, page })
    return { tab: this.catalog.describeBrowserTab(target.browserPageId ?? page, target.worktreeId) }
  }

  async browserTabAnnotations(params: {
    page?: string
    worktree?: string
  }): Promise<BrowserTabAnnotationsResult> {
    if (!params.page) {
      return readBrowserTabAnnotations(this.host, (await this.browserTabCurrent(params)).tab)
    }
    // A named page's notes are saved state: list the tab bar as saved rather than waking a browser.
    const page =
      (await resolveBrowserPageReference(this.host, params.page, params.worktree)) ?? params.page
    const tabs = await this.tabsOf({ worktree: params.worktree, page })
    return readBrowserTabAnnotations(this.host, findListedBrowserTab(tabs, page))
  }

  async browserTabCurrent(params: { worktree?: string }): Promise<BrowserTabCurrentResult> {
    const tab = (await this.browserTabList(params)).tabs.find((candidate) => candidate.active)
    if (!tab) {
      throw new BrowserError('browser_no_tab', 'No browser tab open in this worktree')
    }
    return { tab }
  }

  async browserTabSwitch(
    params: {
      index?: number
      focus?: boolean
    } & BrowserCommandTargetParams
  ): Promise<BrowserTabSwitchResult> {
    const resolvedPage = params.page
      ? ((await resolveBrowserPageReference(this.host, params.page, params.worktree)) ??
        params.page)
      : undefined
    const listed = { tabs: await this.tabsOf({ worktree: params.worktree, page: resolvedPage }) }
    const byPageId = resolvedPage
      ? listed.tabs.findIndex((tab) => tab.browserPageId === resolvedPage)
      : -1
    const switchedIndex = resolvedPage
      ? byPageId >= 0
        ? byPageId
        : listed.tabs.findIndex((tab) => tab.unifiedTabId === resolvedPage)
      : (params.index ?? -1)
    const selected = listed.tabs[switchedIndex]
    if (!selected) {
      const label = params.page ? `Browser page ${params.page}` : `Tab index ${params.index}`
      throw new BrowserError(
        'browser_tab_not_found',
        `${label} out of range (0-${listed.tabs.length - 1})`
      )
    }
    if (selected.loaded === false) {
      try {
        await this.targets.ensureBrowserPageActive(
          selected.worktreeId ?? undefined,
          selected.browserPageId,
          { waitForFirstLoad: true }
        )
      } catch {
        // The switch below reports browser_tab_not_found if the page could not load.
      }
    }
    const pages = this.host.getRuntimeBrowserPageRegistry()
    if (pages.popups?.get(selected.browserPageId)) {
      throw clientHostedPopupSwitchError(selected.browserPageId)
    }
    const clientPage = pages.getPage(selected.browserPageId)
    if (clientPage) {
      this.host
        .getRuntimeBrowserPageRegistry()
        .activatePage(clientPage.browserPageId, clientPage.placement, activeRpcBrowserPagePicker())
      await publishSwitchedBrowserSessionTab(this.host, {
        placementKind: 'client',
        browserPageId: clientPage.browserPageId,
        worktreeId: clientPage.workspaceId,
        focus: params.focus
      })
      return { switched: switchedIndex, browserPageId: clientPage.browserPageId }
    }
    const bridge = this.targets.requireAgentBrowserBridge()
    const worktreeId =
      typeof selected.worktreeId === 'string'
        ? selected.worktreeId
        : params.worktree
          ? (await this.host.resolveBrowserWorkspace(params.worktree)).id
          : undefined
    const result = await bridge.tabSwitch(undefined, worktreeId, selected.browserPageId)
    this.host.getRuntimeBrowserPageRegistry().yieldSelection(worktreeId)
    // Scope focus to the owning worktree; never switch the user's workspace.
    const focusWorktreeId =
      worktreeId ?? browserManager.getWorktreeIdForTab(result.browserPageId) ?? undefined
    await publishSwitchedBrowserSessionTab(this.host, {
      placementKind: 'bridge',
      browserPageId: result.browserPageId,
      worktreeId: focusWorktreeId,
      focus: params.focus
    })
    if (params.focus) {
      this.targets.notifyRendererBrowserPaneFocus(focusWorktreeId, result.browserPageId)
    }
    return { ...result, switched: switchedIndex }
  }
}
