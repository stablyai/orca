import { redactBrowserMetadata } from '../../../../shared/browser/browser-metadata-redaction'
// List saved headless browser tabs immediately; start pages lazily on first use, never merely on host restart.

import type { BrowserBackend } from '../../../browser/browser-backend'
import { BrowserError } from '../../../browser/browser-error'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { BrowserTabInfo } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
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
import { StartingServeBrowserPages } from './serve-browser-page-starts'
import {
  serveBrowserOpenCommand,
  serveBrowserOpenRefusal,
  type OpenedServeBrowserPage
} from './serve-browser-page-open'
import {
  savedPagesInProfile,
  savedPartitionsOf,
  savedTabProfileIds,
  startableSavedPages,
  unstartedTabInfos,
  type RestorableBrowserPage,
  type SavedPartition
} from './serve-browser-page-restore-list'
import {
  applyLoggedLayoutCommand,
  PendingLayoutApplies,
  type LayoutApply
} from './serve-browser-layout-applies'

export class ServeBrowserTabs {
  constructor(
    private readonly deps: {
      /** The page backend while no window hosts the browser tabs, else null. */
      backend: () => BrowserBackend | null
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
  private readonly starting = new StartingServeBrowserPages()
  private readonly closes = new PendingLayoutApplies()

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
   * Every caller for a page while it opens awaits the same promise, failure and cancel included.
   */
  async openThenStart(
    page: OpenedServeBrowserPage,
    start: () => Promise<{ browserPageId: string }>
  ): Promise<{ browserPageId: string }> {
    const applyLayout = ORCA_LAYOUT_OWNER_IS_MAIN ? this.deps.applyLayout : undefined
    page = redactBrowserMetadata(page)
    const { worktreeId, pageId } = page
    const saved = applyLayout && this.deps.backend() ? this.deps.session(worktreeId) : null
    if (!applyLayout || !saved) {
      throw new BrowserError('browser_error', 'This host does not support browser panes.')
    }
    const opening = this.starting.get(pageId)
    if (opening) {
      await opening
      return { browserPageId: pageId }
    }
    if (findSavedBrowserPage(saved, worktreeId, pageId)) {
      // Another screen drew this page from the frame before it ran: it is this page, started once.
      const started = await this.start(worktreeId, pageId)
      if (!started && !this.deps.livePageIds(worktreeId).has(pageId)) {
        throw new BrowserError('browser_tab_not_found', `Browser page ${pageId} could not start.`)
      }
      return { browserPageId: pageId }
    }
    // Registered before the write, so no second caller starts it between the write and the start.
    return this.starting.run(pageId, () => this.openAndStart(page, applyLayout, start))
  }

  /** Whether a page is opening now: it is listed nowhere yet, but callers wait for it. */
  isStarting(pageId: string): boolean {
    return this.starting.has(pageId)
  }

  private async openAndStart(
    page: OpenedServeBrowserPage,
    applyLayout: LayoutApply,
    start: () => Promise<{ browserPageId: string }>
  ): Promise<{ browserPageId: string }> {
    const { worktreeId, pageId } = page
    const outcome = await applyLayout(serveBrowserOpenCommand(page), this.deps.hostId(worktreeId))
    if (!outcome.ok) {
      throw serveBrowserOpenRefusal(outcome.code, page.browserTabId !== undefined)
    }
    this.write(worktreeId, (_hostId, next) =>
      withServeBrowserPageRecord(next, page, page.browserTabId ?? pageId)
    )
    // Closed while main wrote it: the close found nothing to close then, so it closes now.
    if (this.starting.isCancelled(pageId)) {
      this.closed(worktreeId, pageId)
      throw closedWhileOpening()
    }
    const started = await start().catch(async (error: unknown) => {
      this.closed(worktreeId, pageId)
      throw error
    })
    const session = this.deps.session(worktreeId)
    if (
      this.starting.isCancelled(pageId) ||
      !session ||
      !findSavedBrowserPage(session, worktreeId, pageId)
    ) {
      // Closed while it started: the page goes too, so nothing runs that no tab shows.
      this.closed(worktreeId, pageId)
      await this.deps
        .backend()
        ?.closeTab(pageId)
        .catch(() => {})
      throw closedWhileOpening()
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
    this.starting.cancel(pageId)
    // Drop page facts before main closes the tab layout.
    if (ORCA_LAYOUT_OWNER_IS_MAIN && this.deps.applyLayout) {
      return this.closeThroughLayout(worktreeId, pageId, this.deps.applyLayout)
    }
    return this.write(worktreeId, (hostId, session) =>
      withClosedServeBrowserTab(hostId, session, worktreeId, pageId)
    )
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
    return savedPartitionsOf(this.deps.savedWorktreeIds(), this.deps.session)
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
    const session = this.deps.backend() ? this.deps.session(worktreeId) : null
    const saved = session ? findSavedBrowserPage(session, worktreeId, pageId) : null
    if (!session || !saved) {
      return false
    }
    // A page of a tab that keeps others closes alone.
    if (withoutServeBrowserPage(session, saved.tabId, pageId)) {
      this.write(worktreeId, (_hostId, next) => withoutServeBrowserPage(next, saved.tabId, pageId))
      this.trackClose(applyLayout, worktreeId, {
        type: 'closeBrowserPage',
        workspace: worktreeId,
        browserTabId: saved.tabId,
        pageId
      })
      return true
    }
    // Drop pages first so close is visible immediately; refused closes leave only an unlisted tab record.
    this.write(worktreeId, (_hostId, next) => withoutServeBrowserPages(next, saved.tabId))
    this.trackClose(applyLayout, worktreeId, {
      type: 'closeTabs',
      workspace: worktreeId,
      tabIds: [savedBrowserTabEntryId(session, worktreeId, saved.tabId)],
      force: true
    })
    return true
  }

  /** Settles once every close written so far is in main's layout, so a reply's frame shows it. */
  closesSettled(): Promise<void> {
    return this.closes.settled()
  }

  private trackClose(applyLayout: LayoutApply, worktreeId: string, command: LayoutCommand): void {
    this.closes.track(this.applyLogged(applyLayout, worktreeId, command))
  }

  private applyLogged(
    applyLayout: LayoutApply,
    worktreeId: string,
    command: LayoutCommand
  ): Promise<boolean> {
    return applyLoggedLayoutCommand(applyLayout, command, this.deps.hostId(worktreeId))
  }

  private write(
    worktreeId: string,
    change: (
      hostId: ExecutionHostId,
      session: WorkspaceSessionState
    ) => WorkspaceSessionState | null
  ): boolean {
    const session = this.deps.backend() ? this.deps.session(worktreeId) : null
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

function closedWhileOpening(): BrowserError {
  return new BrowserError('browser_tab_not_found', 'The browser tab was closed while it opened.')
}
