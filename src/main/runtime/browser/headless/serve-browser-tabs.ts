import { redactBrowserMetadata } from '#shared/browser/browser-metadata-redaction'
// List saved headless browser tabs immediately; start pages lazily on first use, never merely on host restart.

import { BrowserError } from '../../../browser/browser-error'
import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  findSavedBrowserPage,
  withClosedServeBrowserTab,
  withOpenedServeBrowserTab,
  withServeBrowserPageRecord,
  withServeBrowserPageState,
  withServeBrowserTabProfile,
  withoutServeBrowserPages,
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
  closeSavedClientHostedTabs,
  keepSavedDesktopTabs,
  savedTabOfPage,
  savedPagesInProfile,
  savedPartitionsOf,
  savedTabProfileIds,
  startableSavedPages,
  unstartedTabInfos,
  type SavedPartition,
  type RestorableBrowserPage
} from './serve-browser-page-restore-list'
import type { BrowserTabClientHost } from '#shared/browser/client-hosting/browser-tab-client-host'
import {
  applyLoggedLayoutCommand,
  PendingLayoutApplies,
  type LayoutApply
} from './serve-browser-layout-applies'
import { serveBrowserClose, type ServeBrowserClose } from './serve-browser-tab-close'
import type { ServeBrowserTabsDeps } from './serve-browser-tabs-deps'

export class ServeBrowserTabs {
  constructor(private readonly deps: ServeBrowserTabsDeps) {}

  /** Pages whose tab main wrote and whose page is still starting: listed nowhere until they run. */
  private readonly starting = new StartingServeBrowserPages()
  private readonly closes = new PendingLayoutApplies()

  /** Switch-off only: the tab is saved after its page started. */
  opened(page: ServeBrowserPageState & { profileId?: string; groupId?: string }): void {
    page = redactBrowserMetadata(page)
    this.write(page.worktreeId, (hostId, session) =>
      withOpenedServeBrowserTab(hostId, session, page, this.deps.equalizeGroupSplits())
    )
  }

  /**
   * Main writes the tab (or the page into the tab it joins) first, then the page starts, as main
   * starts a terminal pane. A refused write starts nothing; a failed start closes what was written.
   * Every caller for a page while it opens awaits the same promise, failure and cancel included.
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
    const applyLayout = this.deps.applyLayout
    // With a window, main writes only a desktop-hosted page's tab: the window opens its own pages.
    const writes = applyLayout && (this.deps.windowless() || page.clientHost !== undefined)
    const saved = writes ? this.deps.session(worktreeId) : null
    if (!applyLayout || !saved) {
      throw new BrowserError('browser_error', 'This host does not support browser panes.')
    }
    const opening = this.starting.get(pageId)
    if (opening) {
      await opening
      return { browserPageId: pageId }
    }
    if (this.savedTabOf(saved, worktreeId, pageId)) {
      if (page.clientHost) {
        // Its record outlived its page: its desktop starts it again, never this host's backend.
        return this.starting.run(pageId, start)
      }
      // Another screen drew this page from the frame before it ran: it is this page, started once.
      const started = await this.start(worktreeId, pageId)
      if (!started && !this.deps.livePageIds(worktreeId).has(pageId)) {
        throw new BrowserError('browser_tab_not_found', `Browser page ${pageId} could not start.`)
      }
      return { browserPageId: pageId }
    }
    // Registered before the write, so no second caller starts it between the write and the start.
    return this.starting.run(pageId, () => this.openAndStart(page, applyLayout, start, stop))
  }

  canWriteClientPageTab(worktreeId: string): boolean {
    return !!(this.deps.applyLayout && this.deps.session(worktreeId))
  }

  /** A page opening now is listed nowhere yet, but callers wait for it. */
  isStarting(pageId: string): boolean {
    return this.starting.has(pageId)
  }

  private savedTabOf(session: WorkspaceSessionState, worktreeId: string, pageId: string) {
    return savedTabOfPage(session, worktreeId, pageId, this.deps.windowless())
  }

  private async openAndStart(
    page: OpenedServeBrowserPage,
    applyLayout: LayoutApply,
    start: () => Promise<{ browserPageId: string }>,
    stop: (pageId: string) => Promise<void>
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
      !this.savedTabOf(session, worktreeId, pageId)
    ) {
      // Closed while it started: the page goes too, so nothing runs that no tab shows.
      this.closed(worktreeId, pageId)
      await stop(pageId).catch(() => {})
      throw closedWhileOpening()
    }
    return started
  }

  /** A saved tab follows its page; a page whose tab was closed is not saved again. */
  /** False when a windowless workspace's saved page already has this address and title, so no row changed. */
  navigated(page: ServeBrowserPageState): boolean {
    page = redactBrowserMetadata(page)
    const current = this.deps.windowless() ? this.deps.session(page.worktreeId) : null
    const saved = current && findSavedBrowserPage(current, page.worktreeId, page.pageId)
    if (saved && saved.page.url === page.url && saved.page.title === page.title) {
      return false
    }
    this.write(page.worktreeId, (_hostId, session) => withServeBrowserPageState(session, page))
    return true
  }

  /** A saved tab follows its page into another profile, so the page wakes in it. */
  profileChanged(page: ServeBrowserPageProfile): void {
    if (this.deps.applyLayout) {
      const session = this.deps.backend() ? this.deps.session(page.worktreeId) : null
      const command = session ? serveBrowserTabProfileCommand(session, page) : null
      if (command) {
        void applyLoggedLayoutCommand(
          this.deps.applyLayout,
          command,
          this.deps.hostId(page.worktreeId)
        )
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
    if (this.deps.applyLayout) {
      return this.closeThroughLayout(worktreeId, pageId, this.deps.applyLayout)
    }
    return this.write(worktreeId, (hostId, session) =>
      withClosedServeBrowserTab(
        hostId,
        session,
        worktreeId,
        pageId,
        this.deps.equalizeGroupSplits()
      )
    )
  }

  /** Closes the client-hosted tabs `drops` names: an unpaired desktop's, or ones no desktop came back for. */
  closeClientHostedTabs(
    drops: (clientHost: BrowserTabClientHost, pageIds: readonly string[]) => boolean,
    afterQueuedWrites = false
  ): number {
    const pending = afterQueuedWrites ? this.closes : undefined
    return closeSavedClientHostedTabs(this.deps, drops, this.closeSaved, pending)
  }

  /** Re-stamps saved desktop-only tabs so paired desktops recognise them on reconnect. */
  keepDesktopTabs(): number {
    return keepSavedDesktopTabs(this.deps, this.savedPartitions(), this.closes)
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
      return this.startableIn(id, true).filter(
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
  isSaved = (page: { browserPageId: string; worktreeId: string }): boolean =>
    this.startableIn(page.worktreeId, true).some((saved) => saved.pageId === page.browserPageId)

  /** Drop persisted page record(s) for a tab or page already closed through the layout owner. */
  dropSavedPages = (worktreeId: string, browserTabId: string, pageId?: string): void => {
    this.write(worktreeId, (_hostId, next) => withoutServeBrowserPages(next, browserTabId, pageId))
  }

  /** The workspace whose saved tab shows the page, for a close that names only the page. */
  savedWorktreeOf = (pageId: string): string | undefined =>
    [...this.deps.savedWorktreeIds()].find((id) => {
      const session = this.deps.session(id)
      return session !== null && this.savedTabOf(session, id, pageId) !== null
    })

  /** Whether a saved tab could register once a window mounts it; every worktree's when none is named. */
  hasStartable = (worktreeId: string | undefined): boolean =>
    [...(worktreeId ? [worktreeId] : this.deps.savedWorktreeIds())].some(
      (id) => this.startableIn(id, false).length > 0
    )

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
      // A saved tab with no profileId belongs to built-in 'default', even after the default profile changes.
      profileId: page.profileId ?? 'default'
    })
    return true
  }

  private closeThroughLayout(
    worktreeId: string,
    pageId: string,
    applyLayout: LayoutApply
  ): boolean {
    const session = this.deps.session(worktreeId)
    const tabId = session ? this.savedTabOf(session, worktreeId, pageId) : null
    if (!session || !tabId) {
      return false
    }
    this.closeSaved(worktreeId, serveBrowserClose(session, worktreeId, tabId, pageId), applyLayout)
    return true
  }

  private readonly closeSaved = (
    worktreeId: string,
    close: ServeBrowserClose,
    applyLayout: LayoutApply
  ): void => {
    this.write(worktreeId, (_hostId, next) => close.change(next))
    this.closes.track(
      applyLoggedLayoutCommand(applyLayout, close.command, this.deps.hostId(worktreeId))
    )
  }

  /** Settles once every close written so far is in main's layout, so a reply's frame shows it. */
  closesSettled(): Promise<void> {
    return this.closes.settled()
  }

  private write(
    worktreeId: string,
    change: (
      hostId: WorkspaceSessionPartitionId,
      session: WorkspaceSessionState
    ) => WorkspaceSessionState | null
  ): boolean {
    const canWrite = this.deps.windowless()
    const session = canWrite ? this.deps.session(worktreeId) : null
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

const closedWhileOpening = () =>
  new BrowserError('browser_tab_not_found', 'The browser tab was closed while it opened.')
