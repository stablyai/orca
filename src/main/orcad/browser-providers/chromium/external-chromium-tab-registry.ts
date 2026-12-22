import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { RuntimeBrowserCommandHost } from '../../../runtime/browser/commands/browser-command-contracts'
import type { AgentBrowserOfflineState } from '../../../browser/agent-browser/protocol/agent-browser-offline'
import { BrowserError } from '../../../browser/browser-error'
import { normalizeBrowserNavigationUrl } from '../../../../shared/browser/navigation/browser-url'
import type {
  AgentBrowserTab,
  ExternalChromiumBrowserSession
} from './external-chromium-browser-session'
import {
  externalChromiumTabInfo,
  type ExternalChromiumPageRecord
} from './external-chromium-tab-projection'

const AgentBrowserCreatedTab = lazyZodSchema(() => z.object({ tabId: z.string().min(1) }))

export class ExternalChromiumTabRegistry {
  private readonly pagesByPublicId = new Map<string, ExternalChromiumPageRecord>()
  private readonly pagesByAgentId = new Map<string, ExternalChromiumPageRecord>()
  private readonly activePageIdByWorktree = new Map<string, string>()
  private initialAgentPageId: string | null = null
  private offlinePages = new WeakMap<ExternalChromiumPageRecord, AgentBrowserOfflineState>()
  private firstTarget?: { tabId: string; targetId: string }
  private initialOffline: AgentBrowserOfflineState = 'unknown'
  private newTabOffline: AgentBrowserOfflineState = 'unknown'

  constructor(
    private readonly session: ExternalChromiumBrowserSession,
    private readonly onPageDeleted?: (agentPageId: string) => void,
    private readonly onTabSwitched?: () => void
  ) {}

  initialize(agentPageId: string): void {
    this.initialAgentPageId = agentPageId
  }

  resetOffline(keepDefault = false): void {
    this.offlinePages = new WeakMap()
    this.firstTarget = undefined
    this.newTabOffline = keepDefault && this.newTabOffline
    this.initialOffline = this.newTabOffline
  }

  async selectPage(agentPageId: string): Promise<{ switched: boolean; tab?: AgentBrowserTab }> {
    let selected: AgentBrowserTab | undefined
    for (const tab of await this.session.readTabs()) {
      if (tab.tabId === agentPageId) {
        selected = tab
      }
      if (tab.targetId) {
        // The helper reuses its first tab ID on restart, even if the original tab has closed.
        if (this.firstTarget?.tabId === tab.tabId && this.firstTarget.targetId !== tab.targetId) {
          // Lost launch metadata leaves a fresh browser and a settings relaunch indistinguishable.
          this.newTabOffline &&= 'unknown'
          this.resetOffline(true)
        }
        this.firstTarget ??= { tabId: tab.tabId, targetId: tab.targetId }
      }
    }
    // Selecting even the active tab discards the last snapshot's refs.
    if (!selected?.active) {
      await this.session.run(['tab', agentPageId])
    }
    return { switched: !selected?.active, tab: selected }
  }

  offlineMode(page: ExternalChromiumPageRecord): AgentBrowserOfflineState {
    return this.offlinePages.get(page) ?? this.initialOffline
  }

  recordOfflineChange(
    page: ExternalChromiumPageRecord,
    offline: AgentBrowserOfflineState,
    toggled = false
  ): void {
    const previous = this.offlineMode(page)
    this.offlinePages.set(page, offline)
    // agent-browser applies the last explicit setting to newly created tabs too.
    this.newTabOffline = offline
    if (toggled && offline !== 'unknown' && (previous === 'unknown' || previous === offline)) {
      throw new BrowserError(
        'browser_error',
        `The browser restarted during the toggle. Offline mode is now ${offline ? 'on' : 'off'}. ` +
          'Use orca set offline --state on or --state off to set it explicitly.'
      )
    }
  }

  clear(): void {
    this.resetOffline()
    this.pagesByPublicId.clear()
    this.pagesByAgentId.clear()
    this.activePageIdByWorktree.clear()
    this.initialAgentPageId = null
  }

  getWorktreeIdForTab(browserPageId: string): string | undefined {
    return this.pagesByPublicId.get(browserPageId)?.worktreeId
  }

  async createTab(
    host: RuntimeBrowserCommandHost,
    params: Record<string, unknown>
  ): Promise<unknown> {
    if (typeof params.profileId === 'string' && params.profileId !== 'default') {
      throw new BrowserError(
        'browser_profile_unavailable',
        'Only the default browser profile is available.'
      )
    }
    const worktreeId = await this.resolveWorktreeId(host, params.worktree)
    const requestedPageId =
      typeof params.page === 'string' && params.page.length > 0 ? params.page : undefined
    const existing = requestedPageId ? this.pagesByPublicId.get(requestedPageId) : undefined
    if (existing) {
      if (worktreeId && existing.worktreeId !== worktreeId) {
        throw new BrowserError(
          'browser_tab_not_found',
          `Browser page ${requestedPageId} was not found in this worktree.`
        )
      }
      this.setActivePage(existing)
      return { browserPageId: existing.publicPageId }
    }
    const url = normalizeBrowserNavigationUrl(String(params.url ?? 'about:blank'))
    if (!url) {
      throw new BrowserError(
        'invalid_argument',
        `Unsupported browser URL: ${String(params.url ?? '')}`
      )
    }
    let agentPageId: string
    if (this.initialAgentPageId) {
      agentPageId = this.initialAgentPageId
      this.initialAgentPageId = null
      await this.selectPage(agentPageId)
      await this.session.run(['open', url])
    } else {
      agentPageId = AgentBrowserCreatedTab.parse(await this.session.run(['tab', 'new', url])).tabId
      // Creating a tab switches agent-browser's active tab, resetting child-frame scope.
      this.onTabSwitched?.()
    }
    const publicPageId = requestedPageId ?? randomUUID()
    const page = { agentPageId, publicPageId, worktreeId }
    this.recordOfflineChange(page, this.newTabOffline)
    this.pagesByPublicId.set(publicPageId, page)
    this.pagesByAgentId.set(agentPageId, page)
    this.setActivePage(page)
    await host.markHeadlessBrowserSessionTabActive?.(worktreeId, publicPageId, {
      ...(typeof params.targetGroupId === 'string' ? { targetGroupId: params.targetGroupId } : {}),
      // External creates have no paired-device caller; preserve host-wide focus behavior.
      focusesHost: true
    })
    if (worktreeId) {
      host.notifyHeadlessBrowserSessionTabsChanged?.(worktreeId)
    }
    return { browserPageId: publicPageId }
  }

  async listTabs(
    host: RuntimeBrowserCommandHost,
    params: Record<string, unknown>
  ): Promise<unknown> {
    const requestedWorktreeId = await this.resolveWorktreeId(host, params.worktree)
    const tabs = await this.session.readTabs()
    const liveAgentPageIds = new Set(tabs.map((tab) => tab.tabId))
    for (const page of this.pagesByPublicId.values()) {
      if (!liveAgentPageIds.has(page.agentPageId)) {
        this.deletePage(page)
      }
    }
    const visibleTabs = tabs.flatMap((tab) => {
      const page = this.pagesByAgentId.get(tab.tabId)
      if (!page || (requestedWorktreeId && page.worktreeId !== requestedWorktreeId)) {
        return []
      }
      if (tab.active) {
        this.setActivePage(page)
      }
      return [{ page, tab }]
    })
    return {
      tabs: visibleTabs.map(({ page, tab }, index) => externalChromiumTabInfo(page, tab, index))
    }
  }

  async describeTab(
    host: RuntimeBrowserCommandHost,
    params: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    return this.describePage(await this.resolveTargetPage(host, params))
  }

  async currentTab(
    host: RuntimeBrowserCommandHost,
    params: Record<string, unknown>
  ): Promise<unknown> {
    const worktreeId = await this.resolveWorktreeId(host, params.worktree)
    const page = this.findActivePage(worktreeId)
    if (!page) {
      throw new BrowserError('browser_no_tab', 'No browser tab is active in this worktree.')
    }
    return this.describePage(page)
  }

  async switchTab(
    host: RuntimeBrowserCommandHost,
    params: Record<string, unknown>
  ): Promise<unknown> {
    const worktreeId = await this.resolveWorktreeId(host, params.worktree)
    const pages = [...this.pagesByPublicId.values()].filter(
      (page) => !worktreeId || page.worktreeId === worktreeId
    )
    const page =
      typeof params.page === 'string'
        ? this.pagesByPublicId.get(params.page)
        : typeof params.index === 'number'
          ? pages[params.index]
          : undefined
    if (!page || (worktreeId && page.worktreeId !== worktreeId)) {
      throw new BrowserError('browser_tab_not_found', 'Browser tab was not found in this worktree.')
    }
    if ((await this.selectPage(page.agentPageId)).switched) {
      this.onTabSwitched?.()
    }
    this.setActivePage(page)
    return { switched: pages.indexOf(page), browserPageId: page.publicPageId }
  }

  async closeTab(
    host: RuntimeBrowserCommandHost,
    params: Record<string, unknown>
  ): Promise<unknown> {
    const worktreeId = await this.resolveWorktreeId(host, params.worktree)
    const pages = [...this.pagesByPublicId.values()].filter(
      (page) => !worktreeId || page.worktreeId === worktreeId
    )
    const page =
      typeof params.page === 'string'
        ? this.pagesByPublicId.get(params.page)
        : typeof params.index === 'number'
          ? pages[params.index]
          : this.findActivePage(worktreeId)
    if (!page || (worktreeId && page.worktreeId !== worktreeId)) {
      if (typeof params.page === 'string') {
        throw new BrowserError(
          'browser_tab_not_found',
          'Browser tab was not found in this worktree.'
        )
      }
      return { closed: false }
    }
    await this.session.run(['tab', 'close', page.agentPageId])
    this.deletePage(page)
    // Closing a tab can change agent-browser's active tab and reset its child-frame scope.
    this.onTabSwitched?.()
    if (page.worktreeId) {
      host.notifyHeadlessBrowserSessionTabsChanged?.(page.worktreeId)
    }
    return { closed: true }
  }

  async resolveTargetPage(
    host: RuntimeBrowserCommandHost,
    params: Record<string, unknown>
  ): Promise<ExternalChromiumPageRecord> {
    const worktreeId = await this.resolveWorktreeId(host, params.worktree)
    const page =
      typeof params.page === 'string'
        ? this.pagesByPublicId.get(params.page)
        : this.findActivePage(worktreeId)
    if (!page || (worktreeId && page.worktreeId !== worktreeId)) {
      throw new BrowserError('browser_no_tab', 'No browser tab is active in this worktree.')
    }
    return page
  }

  async describePage(page: ExternalChromiumPageRecord): Promise<Record<string, unknown>> {
    return this.describePageFromTabs(page, await this.session.readTabs())
  }

  describePageFromTabs(
    page: ExternalChromiumPageRecord,
    tabs: readonly AgentBrowserTab[]
  ): Record<string, unknown> {
    const scopedTabs = tabs.filter(
      (tab) => this.pagesByAgentId.get(tab.tabId)?.worktreeId === page.worktreeId
    )
    const index = scopedTabs.findIndex((tab) => tab.tabId === page.agentPageId)
    if (index === -1) {
      this.deletePage(page)
      throw new BrowserError('browser_tab_closed', 'Browser tab is no longer available.')
    }
    return externalChromiumTabInfo(page, scopedTabs[index], index)
  }

  private findActivePage(worktreeId?: string): ExternalChromiumPageRecord | undefined {
    const key = worktreeId ?? ''
    const activePageId = this.activePageIdByWorktree.get(key)
    const active = activePageId ? this.pagesByPublicId.get(activePageId) : undefined
    if (active) {
      return active
    }
    return [...this.pagesByPublicId.values()].find(
      (page) => !worktreeId || page.worktreeId === worktreeId
    )
  }

  private setActivePage(page: ExternalChromiumPageRecord): void {
    this.activePageIdByWorktree.set(page.worktreeId ?? '', page.publicPageId)
  }

  private deletePage(page: ExternalChromiumPageRecord): void {
    this.pagesByPublicId.delete(page.publicPageId)
    this.pagesByAgentId.delete(page.agentPageId)
    this.onPageDeleted?.(page.agentPageId)
    const key = page.worktreeId ?? ''
    if (this.activePageIdByWorktree.get(key) === page.publicPageId) {
      this.activePageIdByWorktree.delete(key)
    }
  }

  private async resolveWorktreeId(
    host: RuntimeBrowserCommandHost,
    worktree: unknown
  ): Promise<string | undefined> {
    return typeof worktree === 'string' && worktree
      ? (await host.resolveBrowserWorkspace(worktree)).id
      : undefined
  }
}
