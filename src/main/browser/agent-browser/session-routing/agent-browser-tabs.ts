import { redactBrowserMetadata } from '#shared/browser/browser-metadata-redaction'
import type {
  BrowserTabInfo,
  BrowserTabListResult,
  BrowserTabSwitchResult
} from '#shared/browser/runtime/runtime-browser-contracts'
import { BrowserError } from '../../browser-error'
import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'
import type { AgentPageCommands } from '../command-queue/agent-page-commands'
import type { AgentPageRouting } from './agent-page-routing'
import { activeRpcBrowserPagePicker } from './person-pick-hold'
import type { RegisteredBrowserPages } from './registered-browser-pages'

type AgentBrowserTabsHost = {
  browserManager: Pick<
    BrowserManager,
    | 'control'
    | 'getBrowserPageAudioRowFields'
    | 'getBrowserPageCertificateFailure'
    | 'getBrowserPageLoadError'
    | 'getPopupPages'
    | 'getSessionProfileIdForTab'
    | 'getWorktreeIdForTab'
    | 'rowState'
    | 'unregisterGuest'
  >
  pages: Pick<RegisteredBrowserPages, 'getRegisteredTabs' | 'getWebContents' | 'resolveTabIdSafe'>
  routing: Pick<
    AgentPageRouting,
    'applyHeldPersonSelections' | 'effectivePage' | 'pointAgentAt' | 'selectForPerson'
  >
  commands: Pick<AgentPageCommands, 'enqueueTargetedCommand'>
  watchPopupClose: (webContentsId: number) => void
  tabsChanged: (worktreeId?: string) => void
}

/** Lists the tabs an agent can use and switches between them, for the agent or a person. */
export class AgentBrowserTabs {
  constructor(private readonly host: AgentBrowserTabsHost) {}

  setActiveTab(webContentsId: number, worktreeId?: string): void {
    if (activeRpcBrowserPagePicker() === 'agent') {
      this.pointAgentAt(webContentsId, worktreeId)
    } else {
      this.selectForPerson(webContentsId, worktreeId)
    }
    this.host.tabsChanged(worktreeId)
  }

  onTabChanged(webContentsId: number, worktreeId?: string): void {
    this.selectForPerson(webContentsId, worktreeId)
    this.host.tabsChanged(worktreeId)
  }

  // Serialize tab switches behind commands targeting the current tab.
  async tabSwitch(
    index: number | undefined,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserTabSwitchResult> {
    return this.host.commands.enqueueTargetedCommand(worktreeId, undefined, async () => {
      const tabs = this.host.pages.getRegisteredTabs(worktreeId)
      // The tab list may change while this switch waits in the queue.
      const liveEntries = [...tabs.entries()].filter(([, wcId]) =>
        this.host.pages.getWebContents(wcId)
      )
      let switchedIndex = index ?? -1
      let resolvedPageId = browserPageId
      if (resolvedPageId) {
        switchedIndex = liveEntries.findIndex(([tabId]) => tabId === resolvedPageId)
      }
      if (switchedIndex < 0 || switchedIndex >= liveEntries.length) {
        const targetLabel =
          resolvedPageId != null ? `Browser page ${resolvedPageId}` : `Tab index ${index}`
        throw new BrowserError(
          'browser_tab_not_found',
          `${targetLabel} out of range (0-${liveEntries.length - 1})`
        )
      }
      const [tabId, wcId] = liveEntries[switchedIndex]
      const owningWorktreeId = worktreeId ?? this.host.browserManager.getWorktreeIdForTab(tabId)
      // Page-only switches must also update the owning workspace for later scoped commands.
      if (activeRpcBrowserPagePicker() === 'agent') {
        this.pointAgentAt(wcId, owningWorktreeId ?? undefined)
      } else {
        this.selectForPerson(wcId, owningWorktreeId ?? undefined)
      }
      this.host.tabsChanged(owningWorktreeId ?? undefined)
      return { switched: switchedIndex, browserPageId: tabId }
    })
  }

  tabList(worktreeId?: string): BrowserTabListResult {
    const { browserManager, pages, routing } = this.host
    routing.applyHeldPersonSelections(worktreeId)
    const popupPages = browserManager.getPopupPages()
    const tabs = pages.getRegisteredTabs(worktreeId, popupPages)
    const popupOpeners = new Map(
      popupPages.map((popup) => [popup.browserPageId, popup.openerBrowserPageId])
    )
    // Match command routing without changing active-tab selection during discovery.
    const routedPageId = routing.effectivePage(worktreeId)
    const result: BrowserTabInfo[] = []
    let index = 0
    let firstLiveWcId: number | null = null
    for (const [tabId, wcId] of tabs) {
      const wc = pages.getWebContents(wcId)
      if (!wc) {
        browserManager.unregisterGuest(tabId)
        continue
      }
      firstLiveWcId ??= wcId
      const openerBrowserPageId = popupOpeners.get(tabId)
      const loadError = browserManager.getBrowserPageLoadError(tabId)
      const certificateFailure = browserManager.getBrowserPageCertificateFailure(tabId)
      const httpStatus = browserManager.rowState.getBrowserPageHttpStatus(tabId)
      result.push(
        redactBrowserMetadata({
          browserPageId: tabId,
          profileId: browserManager.getSessionProfileIdForTab(tabId) ?? 'default',
          index: index++,
          // Failed pages report chrome-error:// instead of the requested URL.
          url: loadError?.validatedUrl ?? wc.getURL() ?? '',
          title: wc.getTitle() ?? '',
          active: tabId === routedPageId,
          ...(httpStatus !== null ? { httpStatus } : {}),
          loadError,
          certificateFailure,
          ...(openerBrowserPageId ? { openerBrowserPageId } : {})
        })
      )
    }
    // Infer an active tab for display without changing command routing.
    if (routedPageId === null && firstLiveWcId !== null && result.length > 0) {
      result[0].active = true
    }
    return { tabs: result }
  }

  /** A server page's sound and agent flags, which its session row carries only when set. */
  getPageRowFields(browserPageId: string): {
    audible?: true
    audioMuted?: true
    agentDriving?: true
    agentDrivingActivityId?: string
  } {
    const { browserManager } = this.host
    const agentDrivingActivityId = browserManager.control.getAgentActivityId(browserPageId)
    return {
      ...browserManager.getBrowserPageAudioRowFields(browserPageId),
      ...(agentDrivingActivityId && { agentDriving: true as const, agentDrivingActivityId })
    }
  }

  private pointAgentAt(webContentsId: number, worktreeId?: string): void {
    const browserPageId = this.host.pages.resolveTabIdSafe(webContentsId)
    if (!browserPageId) {
      return
    }
    this.host.routing.pointAgentAt(browserPageId, worktreeId)
    // Mark the new tab now, or a person's pick before the agent's next command would take it.
    this.host.browserManager.control.beginAgentCommand(browserPageId).end()
    this.host.watchPopupClose(webContentsId)
  }

  private selectForPerson(webContentsId: number, worktreeId?: string): void {
    const browserPageId = this.host.pages.resolveTabIdSafe(webContentsId)
    if (browserPageId) {
      this.host.routing.selectForPerson(browserPageId, worktreeId)
    }
  }
}
