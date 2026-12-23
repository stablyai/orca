import { app } from 'electron'
import type { ChildProcess } from 'node:child_process'
import { BrowserError } from '../../browser-error'
import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'
import type { BrowserPopupPage } from '../../guest-lifecycle/popups/browser-popup-ownership'
import {
  createAgentBrowserProcessEnvironment,
  pointAtEmptyAgentBrowserConfig
} from '../helper-process/agent-browser-process-environment'
import { resolveAgentBrowserBinary } from '../helper-process/agent-browser-binary'
import type { QueuedCommand } from '../command-queue/agent-browser-queued-command'
import type { SessionState } from '../session-lifecycle/agent-browser-session-state'
import { assertAgentBrowserOperands } from '../protocol/agent-browser-operands'
import { resolvePassthroughFrameScopeEffect } from '../observation/agent-browser-snapshot-dom-fallback'
import {
  toBrowserAuthNoticeProfile,
  type BrowserAuthNoticeProfile
} from '../observation/browser-auth-notice'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'

export abstract class AgentBrowserBridgeState {
  // Routes hold page IDs, so a page freed while hidden stays the target and restores on use.
  protected readonly routedPagePerWorktree = new Map<string, string>()
  protected routedPageId: string | null = null
  // A person's tab pick waiting for the agent's tab to go idle; the undefined key is the global target.
  protected readonly heldPersonSelections = new Map<string | undefined, string>()
  private readonly routingReferencesByPage = new Map<
    string,
    { routes: Set<string>; held: Set<string | undefined> }
  >()
  // Each page has its own ref map; a worktree's unpinned refs belong to the page that last minted refs.
  protected readonly refPageByWorktree = new Map<string | undefined, string>()
  protected readonly watchedPopupWebContentsIds = new Set<number>()
  protected readonly sessions = new Map<string, SessionState>()
  protected readonly commandQueues = new Map<string, QueuedCommand[]>()
  protected readonly processingQueues = new Map<string, QueuedCommand>()
  protected readonly agentBrowserBin: string
  protected readonly agentBrowserEnv: NodeJS.ProcessEnv
  // Startup spawns await it; agent commands come long after it lands.
  protected readonly agentBrowserConfigReady: Promise<void>
  protected readonly ownsAgentBrowserSocketDirectory: boolean
  // Enabled routes belong to the page and outlive any one guest or helper.
  protected readonly pageInterceptPatterns = new Map<string, Set<string>>()
  protected readonly pendingSessionCreation = new Map<string, Promise<void>>()
  // Await the old close before reusing its session name, or it can close the replacement.
  protected readonly pendingSessionDestruction = new Map<string, Promise<void>>()
  protected readonly cancelledProcesses = new WeakSet<ChildProcess>()
  protected shutdownStarted = false

  constructor(
    protected readonly browserManager: BrowserManager,
    protected readonly options: AgentBrowserBridgeOptions = {}
  ) {
    this.agentBrowserBin = resolveAgentBrowserBinary()
    const userDataPath = app.getPath('userData')
    const processEnvironment = createAgentBrowserProcessEnvironment({
      inheritedEnv: process.env,
      platform: process.platform,
      userDataPath
    })
    this.agentBrowserEnv = processEnvironment.env
    // A failed write keeps agent-browser's own lookup; a missing file would fail every command.
    this.agentBrowserConfigReady = pointAtEmptyAgentBrowserConfig(
      this.agentBrowserEnv,
      userDataPath
    ).catch(() => {})
    this.ownsAgentBrowserSocketDirectory = processEnvironment.ownsSocketDirectory
  }

  protected recordRefPage(browserPageId: string): void {
    this.refPageByWorktree.set(
      this.browserManager.getWorktreeIdForTab(browserPageId),
      browserPageId
    )
  }

  protected notePassthroughFrameScope(
    sessionName: string,
    webContentsId: number,
    args: readonly string[],
    result?: unknown,
    failed = false
  ): void {
    const session = this.sessions.get(sessionName)
    if (!session) {
      return
    }
    const effect = resolvePassthroughFrameScopeEffect(args, result, failed)
    if (effect === 'unchanged') {
      return
    }
    session.clearChildFrameNavListener?.()
    session.clearChildFrameNavListener = undefined
    if (effect === 'main') {
      session.scopedToChildFrame = false
      return
    }
    session.scopedToChildFrame = true
    const wc = this.getWebContents(webContentsId)
    if (wc && !wc.isDestroyed()) {
      // did-navigate fires only on cross-document main-frame loads, not history.pushState or hash changes.
      const onNavigate = (): void => {
        session.scopedToChildFrame = false
        session.clearChildFrameNavListener = undefined
      }
      wc.once('did-navigate', onNavigate)
      session.clearChildFrameNavListener = () => {
        if (!wc.isDestroyed()) {
          wc.removeListener('did-navigate', onNavigate)
        }
      }
    }
  }

  isListedServerPopupPage(browserPageId: string): boolean {
    return this.browserManager.isListedServerPopupPage(browserPageId)
  }

  hasListedServerPopupPages(worktreeId?: string): boolean {
    return this.browserManager.hasListedServerPopupPages(worktreeId)
  }

  closePopupPage(browserPageId: string): Promise<boolean> {
    return this.browserManager.closePopupPage(browserPageId)
  }

  protected isSessionScopedToChildFrame(sessionName: string): boolean {
    return this.sessions.get(sessionName)?.scopedToChildFrame === true
  }

  protected resolveAuthNoticeProfile(browserPageId: string): BrowserAuthNoticeProfile {
    const rawProfileId = this.browserManager.getSessionProfileIdForTab(browserPageId)
    const profile =
      browserSessionRegistry.getProfile(rawProfileId ?? 'default') ??
      browserSessionRegistry.getDefaultProfile()
    return toBrowserAuthNoticeProfile(profile)
  }

  // Reject flag-like operands on typed commands and verify unpinned refs belong to the targeted page.
  protected assertElementTargets(
    browserPageId: string,
    options: { elements?: readonly (string | undefined)[]; allowFlagElements?: boolean },
    pinnedPage: boolean
  ): void {
    if (!options.elements) {
      return
    }
    if (!options.allowFlagElements) {
      assertAgentBrowserOperands('Element selector', options.elements)
    }
    if (!pinnedPage) {
      this.assertRefsFromPage(browserPageId, options.elements)
    }
  }

  // Refs are numbered per page, so another page's ref would silently match an element here.
  protected assertRefsFromPage(
    browserPageId: string,
    elements: readonly (string | undefined)[]
  ): void {
    const ref = elements.find((element) => element !== undefined && isSnapshotRef(element))
    if (!ref) {
      return
    }
    const snapshotPageId = this.refPageByWorktree.get(
      this.browserManager.getWorktreeIdForTab(browserPageId)
    )
    if (!snapshotPageId || snapshotPageId === browserPageId) {
      return
    }
    // The latest snapshot may have been a pinned look elsewhere, so the snapshot hint comes first.
    const pinnedRetry = this.browserManager.getWebContentsIdByTabId().has(snapshotPageId)
      ? `, or pass --page ${snapshotPageId} if ${ref} came from that page's snapshot`
      : ''
    throw new BrowserError(
      'browser_stale_ref',
      `The latest snapshot was of page ${snapshotPageId}, not the current tab (page ${browserPageId}), so ${ref} may point at the wrong element. Run snapshot to get refs for page ${browserPageId}${pinnedRetry}.`
    )
  }

  protected resolveTabIdSafe(webContentsId: number): string | null {
    return (
      this.browserManager.getTabIdForWebContentsId(webContentsId) ??
      this.findPopupPage(webContentsId)?.browserPageId ??
      null
    )
  }

  protected findPopupPage(webContentsId: number): BrowserPopupPage | undefined {
    return this.browserManager
      .getPopupPages()
      .find((popup) => popup.webContentsId === webContentsId)
  }

  protected assertNotInterrupted(entry: QueuedCommand | undefined): void {
    if (entry?.interrupted) {
      throw new BrowserError('browser_dialog_opened', 'A dialog interrupted this command')
    }
  }

  // The socket can turn over between dispatch and reply, even during a single batch.
  protected forgetHelperState(name: string, proxy: SessionState['proxy']): void {
    const session = this.sessions.get(name)
    if (session?.proxy === proxy) {
      // Delayed acknowledgments may still write to the previous connection's set.
      session.activeInterceptPatterns = new Set()
      session.rawRoutes?.invalidate()
      session.hasDeltaBaseline = false
    }
  }

  protected getWebContents(webContentsId: number): Electron.WebContents | null {
    try {
      const { webContents } = require('electron')
      const target = webContents.fromId(webContentsId)
      return target && !target.isDestroyed() ? target : null
    } catch {
      return null
    }
  }

  getRegisteredPageWebContentsId(browserPageId: string, worktreeId?: string): number | undefined {
    const tabs = this.browserManager.getWebContentsIdByTabId()
    const webContentsId = tabs.get(browserPageId)
    if (webContentsId !== undefined) {
      return !worktreeId || this.browserManager.getWorktreeIdForTab(browserPageId) === worktreeId
        ? webContentsId
        : undefined
    }
    const popup = this.browserManager
      .getPopupPages()
      .find((page) => page.browserPageId === browserPageId)
    return popup &&
      tabs.has(popup.openerBrowserPageId) &&
      (!worktreeId ||
        this.browserManager.getWorktreeIdForTab(popup.openerBrowserPageId) === worktreeId)
      ? popup.webContentsId
      : undefined
  }

  protected registeredTabsWithoutPopups(worktreeId?: string): Map<string, number> {
    const tabs = new Map<string, number>()
    for (const [tabId, wcId] of this.browserManager.getWebContentsIdByTabId()) {
      if (!worktreeId || this.browserManager.getWorktreeIdForTab(tabId) === worktreeId) {
        tabs.set(tabId, wcId)
      }
    }
    return tabs
  }

  protected setRoutedPageId(key: string | undefined, pageId: string | null): void {
    if (key === undefined) {
      this.routedPageId = pageId
      return
    }
    const previous = this.routedPagePerWorktree.get(key)
    if (previous === pageId || (previous === undefined && pageId === null)) {
      return
    }
    if (previous !== undefined) {
      const references = this.routingReferencesByPage.get(previous)
      references?.routes.delete(key)
      this.pruneRoutingReferences(previous)
    }
    if (pageId === null) {
      this.routedPagePerWorktree.delete(key)
    } else {
      this.routedPagePerWorktree.set(key, pageId)
      this.routingReferences(pageId).routes.add(key)
    }
  }

  protected setHeldPersonSelection(key: string | undefined, pageId: string | null): void {
    const previous = this.heldPersonSelections.get(key)
    if (previous === pageId || (previous === undefined && pageId === null)) {
      return
    }
    if (previous !== undefined) {
      const references = this.routingReferencesByPage.get(previous)
      references?.held.delete(key)
      this.pruneRoutingReferences(previous)
    }
    if (pageId === null) {
      this.heldPersonSelections.delete(key)
    } else {
      this.heldPersonSelections.set(key, pageId)
      this.routingReferences(pageId).held.add(key)
    }
  }

  private routingReferences(pageId: string): {
    routes: Set<string>
    held: Set<string | undefined>
  } {
    let references = this.routingReferencesByPage.get(pageId)
    if (!references) {
      references = { routes: new Set(), held: new Set() }
      this.routingReferencesByPage.set(pageId, references)
    }
    return references
  }

  private pruneRoutingReferences(pageId: string): void {
    const references = this.routingReferencesByPage.get(pageId)
    if (references && references.routes.size === 0 && references.held.size === 0) {
      this.routingReferencesByPage.delete(pageId)
    }
  }

  /** Moves every route at one page to another; true when the agent's route moved. */
  protected retargetRouting(fromPageId: string, toPageId: string | null): boolean {
    const references = this.routingReferencesByPage.get(fromPageId)
    const moved = this.routedPageId === fromPageId || (references?.routes.size ?? 0) > 0
    if (fromPageId === toPageId) {
      return moved
    }
    if (this.routedPageId === fromPageId) {
      this.setRoutedPageId(undefined, toPageId)
    }
    if (references) {
      for (const key of references.routes) {
        this.setRoutedPageId(key, toPageId)
      }
      for (const key of references.held) {
        this.setHeldPersonSelection(key, toPageId)
      }
    }
    return moved
  }
}

// agent-browser reads `@e3`, `ref=e3` and bare `e3` as snapshot refs.
function isSnapshotRef(element: string): boolean {
  return /^(?:@|ref=)?e\d+$/.test(element)
}

export type AgentBrowserBridgeOptions = {
  onTabsChanged?: (worktreeId?: string) => void
}
