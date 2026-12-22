import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import { classifyErrorCode } from '../helper-process/agent-browser-command-errors'
import { agentBrowserBatchInput } from '../protocol/agent-browser-batch-command'
import { applyInterceptPatterns } from '../protocol/agent-browser-intercept'
import type { SessionState } from './agent-browser-session-state'
import { CdpWsProxy } from '../../cdp/transport/cdp-ws-proxy'
import { BrowserError } from '../../browser-error'
import { ORCA_TAB_SESSION_PREFIX } from './agent-browser-session-name'
import { AgentBrowserBridgeRawProcess } from '../helper-process/agent-browser-bridge-raw-process'
import type { AgentBrowserCleanupOptions } from './agent-browser-cleanup-options'
import { AGENT_BROWSER_CLEANUP_TIMEOUT_MS } from './agent-browser-cleanup-options'
import { waitForAgentBrowserSessionExit } from './agent-browser-session-reset'
import { runOutsideRemoteCliBrowserScope } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'

export abstract class AgentBrowserBridgeLifecycle extends AgentBrowserBridgeRawProcess {
  async onTabClosed(webContentsId: number): Promise<void> {
    const browserPageId = this.resolveTabIdSafe(webContentsId)
    const owningWorktreeId = browserPageId
      ? this.browserManager.getWorktreeIdForTab(browserPageId)
      : undefined
    if (browserPageId) {
      let nextWorktreePageId: string | null = null
      if (owningWorktreeId && this.routedPagePerWorktree.get(owningWorktreeId) === browserPageId) {
        nextWorktreePageId = this.selectFallbackRoutedPage(owningWorktreeId, browserPageId)
      }
      if (this.routedPageId === browserPageId) {
        this.setRoutedPageId(undefined, nextWorktreePageId)
      }
      await this.onPageClosed(browserPageId)
    }
    this.options.onTabsChanged?.(owningWorktreeId)
  }

  /** Offscreen backends unregister guests before cleanup, so close by page ID. */
  async onPageClosed(browserPageId: string): Promise<void> {
    // Routes outlive a freed guest but not a closed page.
    this.retargetRouting(browserPageId, null)
    const sessionName = `${ORCA_TAB_SESSION_PREFIX}${browserPageId}`
    this.pageInterceptPatterns.delete(sessionName)
    await this.destroySession(sessionName)
  }

  /** The agent routed requests or is capturing HAR on this page; freeing the page would drop both. */
  holdsPageNetworkState(browserPageId: string): boolean {
    const sessionName = `${ORCA_TAB_SESSION_PREFIX}${browserPageId}`
    const session = this.sessions.get(sessionName)
    return session?.activeCapture === true || this.pageInterceptPatterns.has(sessionName)
  }

  protected async syncRoutes(key: string, next?: Set<string>, signal?: AbortSignal): Promise<void> {
    const session = this.requireLiveSession(key)
    const assertCurrent = () => this.requireLiveSession(key, session)
    const enabled = this.pageInterceptPatterns.get(key) ?? new Set<string>()
    const active = session.activeInterceptPatterns
    const run = (commands: string[][]): Promise<unknown> => {
      assertCurrent()
      throwIfSignalAborted(signal)
      return this.execAgentBrowser(key, ['batch', '--bail'], {
        cliArgv: true,
        signal,
        skipInterceptRestore: true,
        stdinText: agentBrowserBatchInput(...commands)
      })
    }
    const prefix = 'Route update failed. Retry or run orca intercept disable. '
    const commandError = (message: string) =>
      this.createCommandError(key, prefix + message, classifyErrorCode(message))
    if (session.unconfirmedRoutes?.size) {
      await applyInterceptPatterns('unroute', session.unconfirmedRoutes, run, commandError)
      session.unconfirmedRoutes = undefined
    }
    await applyInterceptPatterns(
      'route',
      next ?? enabled,
      run,
      commandError,
      (pattern) => {
        assertCurrent()
        active.add(pattern)
        enabled.add(pattern)
        this.pageInterceptPatterns.set(key, enabled)
      },
      active,
      (patterns) => {
        const unknown = (p: string) => !enabled.has(p) && !session.rawRoutes?.has(p)
        session.unconfirmedRoutes = new Set(patterns.filter(unknown))
      }
    )
    if (next && enabled.size > next.size) {
      await applyInterceptPatterns(
        'unroute',
        enabled,
        run,
        commandError,
        (pattern) => {
          assertCurrent().activeInterceptPatterns.delete(pattern)
          session.rawRoutes?.delete(pattern)
        },
        next,
        (patterns) => patterns.forEach((pattern) => active.delete(pattern))
      )
    }
    // A partial replay can cross the idle deadline after skipping previously installed globs.
    if (assertCurrent().activeInterceptPatterns.size < (next ?? enabled).size) {
      throw this.createCommandError(
        key,
        'The browser helper restarted while installing routes. Retry the command or run orca intercept disable.',
        'browser_error'
      )
    }
    if (next) {
      this.pageInterceptPatterns.set(key, next)
    }
  }

  protected replaceRoutes(
    name: string,
    session: SessionState,
    { enabled, active }: { enabled: Set<string>; active?: Set<string> },
    source?: Set<string>
  ): void {
    // Publish the whole replacement at once so a guest swap never sees a partially pruned set.
    this.requireLiveSession(name, session)
    session.activeInterceptPatterns =
      active && session.activeInterceptPatterns === source ? active : new Set()
    if (enabled.size) {
      this.pageInterceptPatterns.set(name, enabled)
    } else {
      if (!source) {
        session.unconfirmedRoutes = undefined
      }
      this.pageInterceptPatterns.delete(name)
    }
  }

  async onProcessSwap(
    browserPageId: string,
    _newWebContentsId: number,
    _previousWebContentsId?: number
  ): Promise<void> {
    // Process swaps preserve page IDs, and so routes, but replace the guest and its session.
    const sessionName = `${ORCA_TAB_SESSION_PREFIX}${browserPageId}`
    const owningWorktreeId = this.browserManager.getWorktreeIdForTab(browserPageId)
    await this.destroySession(sessionName)
    this.options.onTabsChanged?.(owningWorktreeId ?? undefined)
  }
  // A closed popup ends its session and hands the agent back to its opener, not the first listed tab.
  protected watchPopupClose(webContentsId: number): void {
    if (this.watchedPopupWebContentsIds.has(webContentsId)) {
      return
    }
    const popup = this.findPopupPage(webContentsId)
    const contents = popup ? this.getWebContents(webContentsId) : null
    if (!popup || !contents) {
      return
    }
    this.watchedPopupWebContentsIds.add(webContentsId)
    contents.once('destroyed', () => {
      this.watchedPopupWebContentsIds.delete(webContentsId)
      // A person's tab pick held while the agent drove the popup must keep waiting on the opener.
      if (
        this.browserManager.getGuestWebContentsId(popup.openerBrowserPageId) !== null &&
        this.retargetRouting(popup.browserPageId, popup.openerBrowserPageId)
      ) {
        this.browserManager.handOverAgentActivity(popup.browserPageId, popup.openerBrowserPageId)
      }
      const closeSession = (): void => void this.onPageClosed(popup.browserPageId)
      // The click that makes a popup close itself reports its own result, not a kill.
      const running = this.sessions.get(
        `${ORCA_TAB_SESSION_PREFIX}${popup.browserPageId}`
      )?.activeProcess
      if (running) {
        running.once('close', closeSession)
      } else {
        closeSession()
      }
    })
  }

  protected async ensureSession(
    sessionName: string,
    browserPageId: string,
    webContentsId: number
  ): Promise<void> {
    const pendingDestruction = this.pendingSessionDestruction.get(sessionName)
    if (pendingDestruction) {
      await pendingDestruction
    }
    this.assertCommandAdmission()

    const existing = this.sessions.get(sessionName)
    if (existing?.webContentsId === webContentsId) {
      return
    }
    if (existing) {
      // A renderer reload gives the page a new guest without a process-swap notice.
      await this.destroySession(sessionName, {
        closeTimeoutMs: AGENT_BROWSER_CLEANUP_TIMEOUT_MS,
        keepQueuedCommands: true
      })
      this.assertCommandAdmission()
    }

    // Coalesce creation to avoid leaking duplicate proxies and debugger connections.
    const pending = this.pendingSessionCreation.get(sessionName)
    if (pending) {
      await pending
      this.assertCommandAdmission()
      return
    }

    const createSession = async (): Promise<void> => {
      const wc = this.getWebContents(webContentsId)
      if (!wc) {
        throw new BrowserError(
          'browser_tab_not_found',
          `Browser page ${browserPageId} is no longer available`
        )
      }

      // Reset daemon sessions that may retain a CDP port from an earlier Orca process.
      await this.closeStaleAgentBrowserSession(sessionName)

      const proxy = new CdpWsProxy(
        wc,
        (purpose) =>
          purpose === 'screenshot'
            ? this.browserManager.holdPaintForScreenshot(webContentsId)
            : this.browserManager.holdPaintForCapture(webContentsId),
        () => this.browserManager.guardUserFocusForAgentInput(webContentsId),
        (input) => this.browserManager.showAgentPointer(wc, input),
        (used) => used && this.forgetHelperState(sessionName, proxy)
      )
      const cdpEndpoint = await proxy.start()

      this.sessions.set(sessionName, {
        proxy,
        cdpEndpoint,
        consecutiveTimeouts: 0,
        activeInterceptPatterns: new Set(),
        activeCapture: false,
        webContentsId,
        activeProcess: null
      })
      this.watchPopupClose(webContentsId)
    }

    // Proxy sockets outlive individual remote requests and must not inherit their revocable scope.
    const promise = runOutsideRemoteCliBrowserScope(createSession)
    this.pendingSessionCreation.set(sessionName, promise)
    try {
      await promise
    } finally {
      this.pendingSessionCreation.delete(sessionName)
    }
  }

  protected async destroySession(
    sessionName: string,
    options: AgentBrowserCleanupOptions = { closeTimeoutMs: AGENT_BROWSER_CLEANUP_TIMEOUT_MS }
  ): Promise<void> {
    const pendingDestruction = this.pendingSessionDestruction.get(sessionName)
    if (pendingDestruction) {
      await pendingDestruction
      return
    }

    const pendingCreation = this.pendingSessionCreation.get(sessionName)
    if (pendingCreation) {
      // Wait for creation so a late proxy cannot survive teardown.
      try {
        await pendingCreation
      } catch {
        // The creating caller handles its error; teardown still rejects queued commands.
      }
    }

    const session = this.sessions.get(sessionName)
    if (!session) {
      if (!options.keepQueuedCommands) {
        this.rejectQueuedCommandsForClosedSession(sessionName)
      }
      return
    }

    this.sessions.delete(sessionName)
    session.clearChildFrameNavListener?.()
    this.pendingSessionCreation.delete(sessionName)

    if (!options.keepQueuedCommands) {
      this.rejectQueuedCommandsForClosedSession(sessionName)
    }

    if (session.activeProcess) {
      // Cancel running work immediately instead of waiting for its exec timeout.
      this.cancelledProcesses.add(session.activeProcess)
      try {
        session.activeProcess.kill()
      } catch {}
      session.activeProcess = null
    }

    const destroy = (async (): Promise<void> => {
      try {
        // Close the named daemon within the quit barrier's budget.
        await this.runAgentBrowserRaw(
          sessionName,
          ['--session', sessionName, 'close'],
          options.closeTimeoutMs === undefined ? undefined : { timeoutMs: options.closeTimeoutMs }
        )
        await waitForAgentBrowserSessionExit({
          ownsSocketDirectory: this.ownsAgentBrowserSocketDirectory,
          socketDirectory: this.agentBrowserEnv.AGENT_BROWSER_SOCKET_DIR,
          sessionName
        })
      } catch {}

      await session.proxy.stop()
    })()
    this.pendingSessionDestruction.set(sessionName, destroy)
    try {
      await destroy
    } finally {
      this.pendingSessionDestruction.delete(sessionName)
    }
  }

  protected rejectQueuedCommandsForClosedSession(sessionName: string): void {
    const queue = this.commandQueues.get(sessionName)
    this.commandQueues.delete(sessionName)
    this.processingQueues.delete(sessionName)
    if (queue) {
      const err = new BrowserError(
        'browser_tab_closed',
        'Tab was closed while commands were queued'
      )
      for (const cmd of queue) {
        cmd.reject(err)
      }
      queue.length = 0
    }
  }
}
