import { redactBrowserMetadata } from '../../../../shared/browser/browser-metadata-redaction'
// List saved headless browser tabs immediately; start pages lazily on first use, never merely on host restart.

import type { BrowserBackend } from '../../../browser/browser-backend'
import { BrowserError } from '../../../browser/browser-error'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { BrowserTabInfo } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type {
  LayoutApplyOutcome,
  LayoutCommand
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import {
  findSavedBrowserPage,
  savedBrowserTabEntryId,
  withClosedServeBrowserTab,
  withOpenedServeBrowserTab,
  withoutServeBrowserPage,
  withoutServeBrowserPages,
  withServeBrowserPageRecord,
  withServeBrowserPageState,
  withServeBrowserTabProfile,
  serveBrowserTabProfileCommand,
  type ServeBrowserPageProfile,
  type ServeBrowserPageState
} from './serve-browser-tab-layout'
import {
  serveBrowserOpenCommand,
  serveBrowserOpenRefusal,
  type OpenedServeBrowserPage
} from './serve-browser-page-open'
import {
  clientHostedSavedTabs,
  savedPagesInProfile,
  savedTabProfileIds,
  startableSavedPages,
  unstartedTabInfos,
  type SavedPartition,
  type RestorableBrowserPage
} from './serve-browser-page-restore-list'
import type { BrowserTabClientHost } from '../../../../shared/browser/client-hosting/browser-tab-client-host'

type LayoutApply = (command: LayoutCommand, hostId: ExecutionHostId) => Promise<LayoutApplyOutcome>

export class ServeBrowserTabs {
  constructor(
    private readonly deps: {
      /** The page backend while no window hosts the browser tabs, else null. */
      backend: () => BrowserBackend | null
      /** No window hosts the browser tabs, so this saves them (with or without a page backend). */
      windowless: () => boolean
      livePageIds: (worktreeId: string) => ReadonlySet<string>
      /** Every workspace that holds a saved browser tab, whatever else it holds. */
      savedWorktreeIds: () => Iterable<string>
      session: (worktreeId: string) => WorkspaceSessionState | null
      hostId: (worktreeId: string) => ExecutionHostId
      save: (worktreeId: string, session: WorkspaceSessionState) => void
      /** `layout.apply` on one partition; set only in a layout-owner build. */
      applyLayout?: LayoutApply
    }
  ) {}

  /** Pages whose tab main wrote and whose page is still starting: listed nowhere until they run. */
  private readonly starting = new Map<string, Promise<unknown>>()

  /** Switch-off only: the tab is saved after its page started. */
  opened(page: ServeBrowserPageState & { profileId?: string; groupId?: string }): void {
    page = redactBrowserMetadata(page)
    this.write(page.worktreeId, (hostId, session) =>
      withOpenedServeBrowserTab(hostId, session, page)
    )
  }

  /**
   * Main writes the tab (or the page into the tab it joins) first, then the page starts, as main
   * starts a terminal pane. A refused write starts nothing; a failed start closes what was written.
   */
  async openThenStart(
    page: OpenedServeBrowserPage,
    start: () => Promise<{ browserPageId: string }>,
    /** Stops a page that started after its tab was closed; a server page's by default. */
    stop: (pageId: string) => Promise<void> = async (pageId) =>
      this.deps.backend()?.closeTab(pageId)
  ): Promise<{ browserPageId: string }> {
    page = redactBrowserMetadata(page)
    const { worktreeId, pageId } = page
    const applyLayout = ORCA_LAYOUT_OWNER_IS_MAIN ? this.deps.applyLayout : undefined
    const saved = applyLayout && this.deps.windowless() ? this.deps.session(worktreeId) : null
    if (!applyLayout || !saved) {
      throw new BrowserError('browser_error', 'This host does not support browser panes.')
    }
    if (findSavedBrowserPage(saved, worktreeId, pageId)) {
      // Another screen drew this page from the frame before it ran: it is this page, started once.
      await this.start(worktreeId, pageId)
      return { browserPageId: pageId }
    }
    const outcome = await applyLayout(serveBrowserOpenCommand(page), this.deps.hostId(worktreeId))
    if (!outcome.ok) {
      throw serveBrowserOpenRefusal(outcome.code, page.browserTabId !== undefined)
    }
    this.write(worktreeId, (_hostId, next) =>
      withServeBrowserPageRecord(next, page, page.browserTabId ?? pageId)
    )
    const running = start().finally(() => this.starting.delete(pageId))
    this.starting.set(pageId, running)
    const started = await running.catch((error: unknown) => {
      this.closed(worktreeId, pageId)
      throw error
    })
    if (!findSavedBrowserPage(this.deps.session(worktreeId) ?? saved, worktreeId, pageId)) {
      // Closed while it started: the page goes too, so nothing runs that no tab shows.
      await stop(pageId).catch(() => {})
      throw new BrowserError('browser_tab_not_found', 'The browser tab was closed while it opened.')
    }
    return started
  }

  /** A saved tab follows its page; a page whose tab was closed is not saved again. */
  navigated(page: ServeBrowserPageState): void {
    page = redactBrowserMetadata(page)
    this.write(page.worktreeId, (_hostId, session) => withServeBrowserPageState(session, page))
  }

  /** A saved tab follows its page into another profile, so the page wakes in it. */
  profileChanged(page: ServeBrowserPageProfile): void {
    if (ORCA_LAYOUT_OWNER_IS_MAIN && this.deps.applyLayout) {
      const session = this.deps.backend() ? this.deps.session(page.worktreeId) : null
      const command = session ? serveBrowserTabProfileCommand(session, page) : null
      if (command) {
        void this.applyLogged(this.deps.applyLayout, page.worktreeId, command)
      }
      return
    }
    this.write(page.worktreeId, (hostId, session) =>
      withServeBrowserTabProfile(hostId, session, page)
    )
  }

  /** A closed page's tab, true when one was saved; a page destroyed with the process is not a close. */
  closed(worktreeId: string, pageId: string): boolean {
    // Drop page facts before main closes the tab layout.
    if (ORCA_LAYOUT_OWNER_IS_MAIN && this.deps.applyLayout) {
      return this.closeThroughLayout(worktreeId, pageId, this.deps.applyLayout)
    }
    return this.write(worktreeId, (hostId, session) =>
      withClosedServeBrowserTab(hostId, session, worktreeId, pageId)
    )
  }

  /** Closes the client-hosted tabs `drops` names: an unpaired desktop's, or ones no desktop came back for. */
  closeClientHostedTabs(
    drops: (clientHost: BrowserTabClientHost, pageIds: readonly string[]) => boolean
  ): number {
    const applyLayout = this.deps.applyLayout
    if (!applyLayout || !this.deps.windowless()) {
      return 0
    }
    // By tab: a desktop's own tab has no page record here.
    const closes = this.savedPartitions().flatMap(({ worktreeId, session }) =>
      clientHostedSavedTabs(session, worktreeId, drops).map(
        (tabId) => () => this.closeSavedTab(worktreeId, session, tabId, applyLayout)
      )
    )
    closes.forEach((close) => close())
    return closes.length
  }

  /** The unified tab showing a page, which a window keys pin and colour by: the saved one, else the page's. */
  unifiedTabId(worktreeId: string, pageId: string): string {
    const session = this.deps.session(worktreeId)
    return (session && findSavedBrowserPage(session, worktreeId, pageId)?.tabId) ?? pageId
  }

  /** Saved tabs whose page has not started, listed as running tabs are. */
  listUnstarted(worktreeId: string): BrowserTabInfo[] {
    return unstartedTabInfos(this.listRestorable(worktreeId), worktreeId)
  }

  /** Saved tabs whose page has not started; every worktree's when none is named. */
  private listRestorable(worktreeId: string | undefined): RestorableBrowserPage[] {
    if (!this.deps.backend()) {
      return []
    }
    const worktreeIds = worktreeId ? [worktreeId] : new Set(this.deps.savedWorktreeIds())
    return [...worktreeIds].flatMap((id) => {
      const live = this.deps.livePageIds(id)
      // Switch point: every page of a tab is listed, and startable by its id, as its first is.
      return this.startableIn(id, ORCA_LAYOUT_OWNER_IS_MAIN).filter(
        (page) => !live.has(page.pageId) && !this.starting.has(page.pageId)
      )
    })
  }

  /** Start the named saved page or active workspace tab; false means no tab to report. */
  async start(worktreeId: string | undefined, pageId: string | undefined): Promise<boolean> {
    const starting = pageId ? this.starting.get(pageId) : undefined
    if (starting) {
      // Its create is starting it: wait, so a second caller finds it running instead of starting another.
      return starting.then(
        () => true,
        () => false
      )
    }
    const found = pageId
      ? this.listRestorable(worktreeId).find((page) => page.pageId === pageId)
      : worktreeId
        ? this.activeIn(worktreeId)
        : undefined
    return found ? this.restore(found) : false
  }

  /** Saved web pages, started or not and active or not, whose tab names this profile. */
  pagesInProfile(profileId: string): { worktreeId: string; pageId: string; tabId: string }[] {
    return this.deps.backend() ? savedPagesInProfile(this.savedPartitions(), profileId) : []
  }

  /** Profiles that saved tabs name; a tab with no profile is Default's. */
  savedProfileIds(): Set<string> {
    return this.deps.backend() ? savedTabProfileIds(this.savedPartitions()) : new Set()
  }

  private savedPartitions(): SavedPartition[] {
    return [...new Set(this.deps.savedWorktreeIds())].flatMap((worktreeId) => {
      const session = this.deps.session(worktreeId)
      return session ? [{ worktreeId, session }] : []
    })
  }

  /** Whether the page's tab is saved, so a freed page can start again from it. */
  isSaved(page: { browserPageId: string; worktreeId: string }): boolean {
    return this.startableIn(page.worktreeId, ORCA_LAYOUT_OWNER_IS_MAIN).some(
      (saved) => saved.pageId === page.browserPageId
    )
  }

  /** The workspace whose saved tab shows the page, for a close that names only the page. */
  savedWorktreeOf(pageId: string): string | undefined {
    return [...this.deps.savedWorktreeIds()].find((id) =>
      this.isSaved({ browserPageId: pageId, worktreeId: id })
    )
  }

  /** Whether a saved tab could register once a window mounts it; every worktree's when none is named. */
  hasStartable(worktreeId: string | undefined): boolean {
    const worktreeIds = worktreeId ? [worktreeId] : this.deps.savedWorktreeIds()
    return [...worktreeIds].some((id) => this.startableIn(id, false).length > 0)
  }

  /** The tab a window shows for a worktree with no page running: the recorded one, else the first. */
  private activeIn(worktreeId: string): RestorableBrowserPage | undefined {
    if (this.deps.livePageIds(worktreeId).size > 0) {
      return undefined
    }
    const tabs = this.startableIn(worktreeId, false)
    const recorded = this.deps.session(worktreeId)?.activeBrowserTabIdByWorktree?.[worktreeId]
    return tabs.find((page) => page.tabId === recorded) ?? tabs[0]
  }

  private startableIn(worktreeId: string, allPages: boolean): RestorableBrowserPage[] {
    const session = this.deps.session(worktreeId)
    return session ? startableSavedPages(session, worktreeId, allPages) : []
  }

  // The backend registers the page before it returns, so a second caller finds it running.
  private async restore(page: RestorableBrowserPage): Promise<boolean> {
    const backend = this.deps.backend()
    if (!backend) {
      return false
    }
    await backend.createTab({
      browserPageId: page.pageId,
      url: page.url,
      worktreeId: page.worktreeId,
      ...(page.profileId ? { profileId: page.profileId } : {})
    })
    return true
  }

  private closeThroughLayout(
    worktreeId: string,
    pageId: string,
    applyLayout: LayoutApply
  ): boolean {
    const session = this.deps.windowless() ? this.deps.session(worktreeId) : null
    const saved = session ? findSavedBrowserPage(session, worktreeId, pageId) : null
    if (!session || !saved) {
      return false
    }
    // A page of a tab that keeps others closes alone.
    if (withoutServeBrowserPage(session, saved.tabId, pageId)) {
      this.write(worktreeId, (_hostId, next) => withoutServeBrowserPage(next, saved.tabId, pageId))
      void this.applyLogged(applyLayout, worktreeId, {
        type: 'closeBrowserPage',
        workspace: worktreeId,
        browserTabId: saved.tabId,
        pageId
      })
      return true
    }
    this.closeSavedTab(worktreeId, session, saved.tabId, applyLayout)
    return true
  }

  private closeSavedTab(
    worktreeId: string,
    session: WorkspaceSessionState,
    tabId: string,
    applyLayout: LayoutApply
  ): void {
    // Drop pages first so close is visible immediately; refused closes leave only an unlisted tab record.
    this.write(worktreeId, (_hostId, next) => withoutServeBrowserPages(next, tabId))
    void this.applyLogged(applyLayout, worktreeId, {
      type: 'closeTabs',
      workspace: worktreeId,
      tabIds: [savedBrowserTabEntryId(session, worktreeId, tabId)],
      force: true
    })
  }

  /** True when main applied the command; a refusal or failure is logged, never thrown. */
  private applyLogged(
    applyLayout: LayoutApply,
    worktreeId: string,
    command: LayoutCommand
  ): Promise<boolean> {
    return applyLayout(command, this.deps.hostId(worktreeId)).then(
      (outcome) => {
        if (!outcome.ok) {
          console.warn(`[serve-browser-tabs] ${command.type} refused:`, outcome.code)
        }
        return outcome.ok
      },
      (error: unknown) => {
        console.warn(`[serve-browser-tabs] could not ${command.type}:`, error)
        return false
      }
    )
  }

  private write(
    worktreeId: string,
    change: (
      hostId: ExecutionHostId,
      session: WorkspaceSessionState
    ) => WorkspaceSessionState | null
  ): boolean {
    const session = this.deps.windowless() ? this.deps.session(worktreeId) : null
    const next = session ? change(this.deps.hostId(worktreeId), session) : null
    if (!next) {
      return false
    }
    // Page events/close must tolerate refused saves while writes are frozen.
    try {
      this.deps.save(worktreeId, next)
      return true
    } catch (error) {
      console.warn('[serve-browser-tabs] could not save a browser tab:', error)
      return false
    }
  }
}
