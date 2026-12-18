import { randomUUID } from 'node:crypto'
import { assertDeviceAllows } from '../../../shared/orca-profiles/managed-device-policy'
import type { BrowserWindow } from 'electron'
import '../../../shared/orca-profiles/constants'
import { mapSettledWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import type { BrowserBackend, BrowserBackendCreateTab } from '../browser-backend'
import type { BrowserManager } from '../guest-lifecycle/manager/browser-manager'
import type { AgentBrowserBridge } from '../agent-browser/agent-browser-bridge'
import { BrowserError } from '../browser-error'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
import type { ServeBrowserPageState } from '../../runtime/browser/headless/serve-browser-tab-layout'
import {
  abortAllOffscreenUnloadProbes,
  abortOffscreenUnloadProbe,
  OffscreenPageIdleClock,
  probeOffscreenPageIdleFree,
  type OffscreenFreedPage
} from './offscreen-page-idle-freeing'
import {
  assertOffscreenProfileSwitchValid,
  cancelAllPendingOffscreenCreates,
  cancelPendingOffscreenCreate,
  createOffscreenPageWindow,
  endDebuggerSessions,
  joinPendingOffscreenCreate,
  observeOffscreenPageNavigation,
  prepareOffscreenProfile,
  resolveOffscreenCreateProfile,
  schedulePendingOffscreenCreate,
  startOffscreenPageLoad,
  type PendingOffscreenCreate
} from './offscreen-page-window-lifecycle'
import type { BrowserSessionProfile } from '../../../shared/browser/workspaces/browser-workspace-types'

// orca serve has no renderer for webviews; hidden offscreen BrowserWindows host its pages.
// Headless Linux requires Xvfb; Electron --headless segfaults.

const OWNER_RETIREMENT_CONCURRENCY = 4
const requestedUrlByWindow = new WeakMap<BrowserWindow, string>()

export class OffscreenBrowserBackend implements BrowserBackend {
  private readonly windowsByPageId = new Map<string, BrowserWindow>()
  private readonly pendingCreates = new Map<string, PendingOffscreenCreate>()
  // Reject creates once shutdown starts so pages cannot escape destroyAll's ownership snapshot.
  private shutdownStarted = false
  private readonly pendingOwnerRetirements = new Set<Promise<void>>()
  // A freed page's back/forward list, so waking it under the same id feels like it never left.
  private readonly freedPages = new Map<string, OffscreenFreedPage>()
  private readonly unloadProbes = new Map<string, AbortController>()
  private readonly idleClock: OffscreenPageIdleClock

  constructor(
    private readonly browserManager: BrowserManager,
    private readonly options: {
      getAgentBrowserBridge?: () => Pick<
        AgentBrowserBridge,
        'onPageClosed' | 'onProcessSwap' | 'isRoutedPage' | 'holdsPageNetworkState'
      > | null
      onPageNavigated?: (page: ServeBrowserPageState) => void
      /** Only pages whose tab is saved are freed, since their next use restores them from it. */
      isPageSaved?: (page: { browserPageId: string; worktreeId: string }) => boolean
      /** How long a page may go without a command, capture or viewer before it is freed; 0 keeps it. */
      idleFreeMs?: () => number
    } = {}
  ) {
    this.idleClock = new OffscreenPageIdleClock(() =>
      options.isPageSaved ? (options.idleFreeMs?.() ?? 0) : 0
    )
  }

  private assertCanCreate(browserPageId: string): void {
    assertDeviceAllows('disableEmbeddedBrowser')
    if (this.shutdownStarted) {
      throw new Error('Offscreen browser backend is shutting down')
    }
    if (this.windowsByPageId.has(browserPageId)) {
      throw new Error(`Browser page ${browserPageId} already exists`)
    }
  }

  async createTab(params: BrowserBackendCreateTab): Promise<{ browserPageId: string }> {
    const browserPageId = params.browserPageId ?? randomUUID()
    this.assertCanCreate(browserPageId)
    const profile = resolveOffscreenCreateProfile(params.profileId)
    const identity = {
      profile,
      worktreeId: params.worktreeId,
      url: params.url
    }
    const joined = joinPendingOffscreenCreate(this.pendingCreates, browserPageId, identity)
    if (joined) {
      return joined
    }
    return schedulePendingOffscreenCreate(this.pendingCreates, browserPageId, identity, () => {
      this.assertCanCreate(browserPageId)
      const current = resolveOffscreenCreateProfile(params.profileId, profile.partition)
      return this.createTabSynchronously(browserPageId, params, current)
    })
  }

  private createTabSynchronously(
    browserPageId: string,
    params: BrowserBackendCreateTab,
    profile: BrowserSessionProfile
  ): { browserPageId: string } {
    const win = createOffscreenPageWindow(profile.partition)
    this.windowsByPageId.set(browserPageId, win)
    requestedUrlByWindow.set(win, params.url)

    // Do not wait for navigation: slow or failed loads must leave an operable tab.
    const registered = this.browserManager.registerOffscreenGuest({
      browserPageId,
      worktreeId: params.worktreeId,
      sessionProfileId: profile.id,
      webContentsId: win.webContents.id
    })
    if (!registered) {
      // Registration installs guest policies; destroy refused windows before any navigation.
      this.windowsByPageId.delete(browserPageId)
      win.destroy()
      throw new Error(`Browser page ${browserPageId} was refused`)
    }

    // Install teardown only after registration; a refused id may belong to a document preview.
    win.webContents.once('destroyed', () => {
      // Explicit close already removed ownership and awaits bridge retirement.
      if (this.windowsByPageId.get(browserPageId) !== win) {
        return
      }
      void this.retirePageOwner(browserPageId)
      this.windowsByPageId.delete(browserPageId)
      this.idleClock.untrack(browserPageId)
      this.browserManager.unregisterGuest(browserPageId)
    })

    const { worktreeId } = params
    const { onPageNavigated } = this.options
    if (worktreeId && onPageNavigated) {
      observeOffscreenPageNavigation(
        win,
        worktreeId,
        browserPageId,
        () => this.windowsByPageId.get(browserPageId) === win,
        onPageNavigated
      )
    }

    if (worktreeId) {
      const onIdle = (): void => this.freeIdlePage(browserPageId, worktreeId, win, onIdle)
      this.idleClock.track(browserPageId, win.webContents, onIdle)
    }

    const freed = this.freedPages.get(browserPageId)
    this.freedPages.delete(browserPageId)
    startOffscreenPageLoad({ win, requestedUrl: params.url, freed, requestedUrlByWindow })

    return { browserPageId }
  }

  async setTabProfile(browserPageId: string, profileId: string): Promise<void> {
    const win = this.windowsByPageId.get(browserPageId)
    if (!win || win.isDestroyed()) {
      throw new Error(`Browser page ${browserPageId} is not running`)
    }
    const targetProfile = browserSessionRegistry.getProfile(profileId)
    if (!targetProfile) {
      throw new BrowserError('invalid_argument', `Browser profile ${profileId} was not found`)
    }
    const contents = win.webContents
    const closed = Promise.withResolvers<never>()
    const cancel = (): void => closed.reject(new Error(`Browser page ${browserPageId} was closed`))
    contents.once('destroyed', cancel)
    try {
      await prepareOffscreenProfile(targetProfile, closed, () =>
        this.switchTabProfile(browserPageId, win, targetProfile)
      )
    } finally {
      contents.off('destroyed', cancel)
    }
  }

  private async switchTabProfile(
    browserPageId: string,
    win: BrowserWindow,
    targetProfile: BrowserSessionProfile
  ): Promise<void> {
    const contents = win.webContents
    assertOffscreenProfileSwitchValid({
      shutdownStarted: this.shutdownStarted,
      browserPageId,
      expectedWin: win,
      currentWin: this.windowsByPageId.get(browserPageId),
      profileId: targetProfile.id,
      expectedPartition: targetProfile.partition
    })
    const previousWebContentsId = contents.id
    const worktreeId = this.browserManager.getWorktreeIdForTab(browserPageId)
    // A page whose first load hasn't committed has no URL yet.
    const url = contents.getURL() || (requestedUrlByWindow.get(win) ?? '')
    // Hand the id over in one synchronous step so no command finds the page missing in between.
    abortOffscreenUnloadProbe(this.unloadProbes, browserPageId)
    this.windowsByPageId.delete(browserPageId)
    this.idleClock.untrack(browserPageId)
    this.browserManager.unregisterGuest(browserPageId, 'guest-destroyed')
    try {
      // Synchronous handoff guarantees getWebContentsId sees the new guest even if a proxy retry failed.
      this.createTabSynchronously(
        browserPageId,
        { browserPageId, url, worktreeId, profileId: targetProfile.id },
        targetProfile
      )
      const nextWebContentsId = this.getWebContentsId(browserPageId)
      if (nextWebContentsId !== null) {
        // Keeps the agent's routes on the page, as a desktop webview's process swap does.
        await this.options
          .getAgentBrowserBridge?.()
          ?.onProcessSwap(browserPageId, nextWebContentsId, previousWebContentsId)
          .catch(() => {})
      }
    } finally {
      if (!win.isDestroyed()) {
        endDebuggerSessions(win)
        win.destroy()
      }
    }
  }

  async closeTab(browserPageId: string): Promise<void> {
    this.freedPages.delete(browserPageId)
    if (this.pendingCreates.has(browserPageId)) {
      await cancelPendingOffscreenCreate(this.pendingCreates, browserPageId)
      // Do not tear down a replacement tab created after this pending create was cancelled.
      return
    }
    // Capture the live window before any await so a stale close cannot destroy a replacement tab.
    const win = this.windowsByPageId.get(browserPageId)
    if (!win) {
      if (await this.browserManager.closePopupPage(browserPageId)) {
        return
      }
      if (!this.windowsByPageId.has(browserPageId) && !this.pendingCreates.has(browserPageId)) {
        this.idleClock.untrack(browserPageId)
        this.browserManager.unregisterGuest(browserPageId, 'page-closed')
      }
      return
    }
    await this.releasePage(browserPageId, 'page-closed', win)
  }

  /** Frees an unused page's renderer; its saved tab stays listed and the next use restores it. */
  private freeIdlePage(
    browserPageId: string,
    worktreeId: string,
    win: BrowserWindow,
    onIdle: () => void
  ): void {
    probeOffscreenPageIdleFree({
      browserPageId,
      worktreeId,
      win,
      onIdle,
      isCurrent: () => !this.shutdownStarted && this.windowsByPageId.get(browserPageId) === win,
      isEnabled: () => (this.options.idleFreeMs?.() ?? 0) > 0,
      isSaved: this.options.isPageSaved,
      browserManager: this.browserManager,
      bridge: this.options.getAgentBrowserBridge?.() ?? null,
      freedPages: this.freedPages,
      unloadProbes: this.unloadProbes,
      idleClock: this.idleClock,
      releasePage: (pageId) => {
        void this.releasePage(pageId, 'guest-destroyed')
      }
    })
  }

  private async releasePage(
    browserPageId: string,
    reason: 'page-closed' | 'guest-destroyed',
    expectedWin?: BrowserWindow
  ): Promise<void> {
    const win = this.windowsByPageId.get(browserPageId)
    if (expectedWin && win !== expectedWin) {
      return
    }
    abortOffscreenUnloadProbe(this.unloadProbes, browserPageId)
    this.windowsByPageId.delete(browserPageId)
    this.idleClock.untrack(browserPageId)
    this.browserManager.unregisterGuest(browserPageId, reason)
    try {
      if (win) {
        await this.retirePageOwner(browserPageId)
      }
    } finally {
      if (win && !win.isDestroyed()) {
        endDebuggerSessions(win)
        win.destroy()
      }
    }
  }

  /** Running pages in this profile. */
  pageIdsInProfile(profileId: string): string[] {
    return [...this.windowsByPageId.keys()].filter(
      (pageId) => this.browserManager.getSessionProfileIdForTab(pageId) === profileId
    )
  }

  ownsTab(browserPageId: string): boolean {
    return this.windowsByPageId.has(browserPageId)
  }

  getWebContentsId(browserPageId: string): number | null {
    const win = this.windowsByPageId.get(browserPageId)
    return win && !win.isDestroyed() ? win.webContents.id : null
  }

  async destroyAll(): Promise<void> {
    this.shutdownStarted = true
    abortAllOffscreenUnloadProbes(this.unloadProbes)
    await cancelAllPendingOffscreenCreates(this.pendingCreates)
    const pageIds = [...this.windowsByPageId.keys()]
    await mapSettledWithConcurrency(pageIds, OWNER_RETIREMENT_CONCURRENCY, (pageId) =>
      this.closeTab(pageId)
    )
    await Promise.all(this.pendingOwnerRetirements)
  }

  private retirePageOwner(browserPageId: string): Promise<void> {
    const bridge = this.options.getAgentBrowserBridge?.()
    if (!bridge) {
      return Promise.resolve()
    }
    const retirement = bridge.onPageClosed(browserPageId).catch(() => {})
    this.pendingOwnerRetirements.add(retirement)
    void retirement.finally(() => this.pendingOwnerRetirements.delete(retirement))
    return retirement
  }
}
