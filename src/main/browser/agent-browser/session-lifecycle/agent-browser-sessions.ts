import { mapSettledWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { unrefTimer } from '#shared/timers/unref-timer'
import { runOutsideRemoteCliBrowserScope } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { getActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import { isAgentRpcCaller } from '../../../runtime/rpc/callers/rpc-caller-identity'
import { BrowserError } from '../../browser-error'
import { assertTeamAllowsBrowserUse } from '../../browser-team-policy'
import { CdpWsProxy } from '../../cdp/transport/cdp-ws-proxy'
import { getBrowserPageIdleDiscard } from '../../guest-lifecycle/browser-page-idle-discard'
import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'
import type { AgentPageQueues } from '../command-queue/agent-page-queues'
import { pageUnavailableError } from '../helper-process/agent-browser-command-errors'
import type { AgentBrowserHelperProcess } from '../helper-process/agent-browser-helper-process'
import { resolvePassthroughFrameScopeEffect } from '../observation/agent-browser-snapshot-dom-fallback'
import type { RegisteredBrowserPages } from '../session-routing/registered-browser-pages'
import type { AgentBrowserCleanupOptions } from './agent-browser-cleanup-options'
import { AGENT_BROWSER_CLEANUP_TIMEOUT_MS } from './agent-browser-cleanup-options'
import { AgentBrowserSession } from './agent-browser-session'

const AGENT_BROWSER_CLEANUP_CONCURRENCY = 4
// Tear down CdpWsProxy and detach webContents.debugger after the helper daemon disconnects so Memory Saver can reclaim idle tabs.
const AGENT_SESSION_DISCONNECTED_IDLE_TEARDOWN_MS = 60_000
const AGENT_SESSION_UNCONNECTED_IDLE_TEARDOWN_MS = 5 * 60_000

type AgentBrowserSessionsHost = {
  browserManager: Pick<BrowserManager, 'control' | 'paintHolds'>
  pages: Pick<RegisteredBrowserPages, 'getWebContents'>
  helperProcess: Pick<
    AgentBrowserHelperProcess,
    'cancel' | 'closeStaleSession' | 'run' | 'sweepOrphans' | 'waitForSessionExit'
  >
  queues: Pick<AgentPageQueues, 'hasPendingWork' | 'rejectForClosedSession'>
  watchPopupClose: (webContentsId: number) => void
  hasInterceptRoutes: (sessionName: string) => boolean
  forgetAllInterceptRoutes: () => void
}

/** Starts, replaces and closes the helper session of each page, and stops admitting work at shutdown. */
export class AgentBrowserSessions {
  private readonly sessions = new Map<string, AgentBrowserSession>()
  private readonly pendingCreation = new Map<string, Promise<void>>()
  // Await the old close before reusing its session name, or it can close the replacement.
  private readonly pendingDestruction = new Map<string, Promise<void>>()
  private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private shutdownStarted = false

  constructor(private readonly host: AgentBrowserSessionsHost) {}

  get(sessionName: string): AgentBrowserSession | undefined {
    return this.sessions.get(sessionName)
  }

  requireLive(sessionName: string, expected?: AgentBrowserSession): AgentBrowserSession {
    const session = this.sessions.get(sessionName)
    if (!session || (expected && expected !== session)) {
      throw pageUnavailableError(sessionName)
    }
    return session
  }

  assertCommandAdmission(): void {
    if (this.shutdownStarted) {
      throw new BrowserError('browser_owner_unavailable', 'Browser runtime is shutting down')
    }
    if (isAgentRpcCaller(getActiveRpcCaller())) {
      assertTeamAllowsBrowserUse()
    }
  }

  async ensure(sessionName: string, browserPageId: string, webContentsId: number): Promise<void> {
    const pendingDestruction = this.pendingDestruction.get(sessionName)
    if (pendingDestruction) {
      await pendingDestruction
    }
    this.assertCommandAdmission()

    this.clearIdleTeardown(sessionName)
    const existing = this.sessions.get(sessionName)
    if (existing?.webContentsId === webContentsId) {
      return
    }
    if (existing) {
      // A renderer reload gives the page a new guest without a process-swap notice.
      await this.destroy(sessionName, {
        closeTimeoutMs: AGENT_BROWSER_CLEANUP_TIMEOUT_MS,
        keepQueuedCommands: true
      })
      this.assertCommandAdmission()
    }

    // Coalesce creation to avoid leaking duplicate proxies and debugger connections.
    const pending = this.pendingCreation.get(sessionName)
    if (pending) {
      await pending
      this.assertCommandAdmission()
      return
    }

    const createSession = async (): Promise<void> => {
      const wc = this.host.pages.getWebContents(webContentsId)
      if (!wc) {
        throw new BrowserError(
          'browser_tab_not_found',
          `Browser page ${browserPageId} is no longer available`
        )
      }

      // Reset daemon sessions that may retain a CDP port from an earlier Orca process.
      await this.host.helperProcess.closeStaleSession(sessionName)

      const { control, paintHolds } = this.host.browserManager
      const proxy = new CdpWsProxy(
        wc,
        (purpose) =>
          purpose === 'screenshot'
            ? paintHolds.holdPaintForScreenshot(webContentsId)
            : paintHolds.holdPaintForCapture(webContentsId),
        () => control.guardUserFocusForAgentInput(webContentsId),
        (input) => control.showAgentPointer(wc, input),
        (used) => used && this.forgetHelperState(sessionName, proxy)
      )
      const cdpEndpoint = await proxy.start()

      const session = new AgentBrowserSession(proxy, cdpEndpoint, webContentsId, browserPageId)
      this.sessions.set(sessionName, session)
      this.scheduleIdleTeardown(sessionName, session, AGENT_SESSION_UNCONNECTED_IDLE_TEARDOWN_MS)
      this.host.watchPopupClose(webContentsId)
    }

    // Proxy sockets outlive individual remote requests and must not inherit their revocable scope.
    const promise = runOutsideRemoteCliBrowserScope(createSession)
    this.pendingCreation.set(sessionName, promise)
    try {
      await promise
    } finally {
      this.pendingCreation.delete(sessionName)
    }
  }

  async destroy(
    sessionName: string,
    options: AgentBrowserCleanupOptions = { closeTimeoutMs: AGENT_BROWSER_CLEANUP_TIMEOUT_MS }
  ): Promise<void> {
    const pendingDestruction = this.pendingDestruction.get(sessionName)
    if (pendingDestruction) {
      await pendingDestruction
      return
    }

    const pendingCreation = this.pendingCreation.get(sessionName)
    if (pendingCreation) {
      // Wait for creation so a late proxy cannot survive teardown.
      try {
        await pendingCreation
      } catch {
        // The creating caller handles its error; teardown still rejects queued commands.
      }
    }

    this.clearIdleTeardown(sessionName)
    const session = this.sessions.get(sessionName)
    if (!session) {
      if (!options.keepQueuedCommands) {
        this.host.queues.rejectForClosedSession(sessionName)
      }
      return
    }

    this.sessions.delete(sessionName)
    session.endFrameScopeWatch()
    this.pendingCreation.delete(sessionName)

    if (!options.keepQueuedCommands) {
      this.host.queues.rejectForClosedSession(sessionName)
    }

    const running = session.activeProcess
    if (running) {
      this.host.helperProcess.cancel(running)
      session.noteProcessEnded(running)
    }

    const destroy = (async (): Promise<void> => {
      try {
        // Close the named daemon within the quit barrier's budget.
        await this.host.helperProcess.run(
          sessionName,
          ['--session', sessionName, 'close'],
          options.closeTimeoutMs === undefined ? undefined : { timeoutMs: options.closeTimeoutMs }
        )
        await this.host.helperProcess.waitForSessionExit(sessionName)
      } catch {}

      await session.proxy.stop()
    })()
    this.pendingDestruction.set(sessionName, destroy)
    try {
      await destroy
    } finally {
      this.pendingDestruction.delete(sessionName)
    }
  }

  async destroyAll(options?: AgentBrowserCleanupOptions): Promise<void> {
    this.shutdownStarted = true
    for (const timer of this.idleTimers.values()) {
      clearTimeout(timer)
    }
    this.idleTimers.clear()
    // Pending creation and destruction can own daemons absent from the session map.
    const sessionNames = new Set([
      ...this.sessions.keys(),
      ...this.pendingCreation.keys(),
      ...this.pendingDestruction.keys()
    ])
    await mapSettledWithConcurrency(
      [...sessionNames],
      AGENT_BROWSER_CLEANUP_CONCURRENCY,
      (sessionName) => this.destroy(sessionName, options)
    )
    this.host.forgetAllInterceptRoutes()
  }

  sweepOrphans(): Promise<string[]> {
    return this.host.helperProcess.sweepOrphans(
      (sessionName) => this.sessions.has(sessionName) || this.pendingCreation.has(sessionName)
    )
  }

  notePassthroughFrameScope(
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
    if (effect === 'main') {
      session.scopeToMainFrame()
      return
    }
    session.scopeToChildFrame(this.host.pages.getWebContents(webContentsId))
  }

  // The socket can turn over between dispatch and reply, even during a single batch.
  private forgetHelperState(sessionName: string, proxy: CdpWsProxy): void {
    const session = this.sessions.get(sessionName)
    if (session?.proxy === proxy) {
      session.forgetHelperState()
      this.scheduleIdleTeardown(sessionName, session, AGENT_SESSION_DISCONNECTED_IDLE_TEARDOWN_MS)
    }
  }

  private clearIdleTeardown(sessionName: string): void {
    const timer = this.idleTimers.get(sessionName)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.idleTimers.delete(sessionName)
    }
  }

  private scheduleIdleTeardown(
    sessionName: string,
    session: AgentBrowserSession,
    delayMs: number
  ): void {
    this.clearIdleTeardown(sessionName)
    if (this.shutdownStarted) {
      return
    }
    const timer = setTimeout(() => {
      if (this.idleTimers.get(sessionName) === timer) {
        this.idleTimers.delete(sessionName)
      }
      if (this.shutdownStarted || this.sessions.get(sessionName) !== session) {
        return
      }
      if (session.proxy.hasActiveClient()) {
        return
      }
      if (
        session.activeProcess !== null ||
        session.activeCapture ||
        this.host.queues.hasPendingWork(sessionName) ||
        this.host.hasInterceptRoutes(sessionName)
      ) {
        return
      }
      const { browserPageId } = session
      void this.destroy(sessionName, {
        closeTimeoutMs: AGENT_BROWSER_CLEANUP_TIMEOUT_MS,
        keepQueuedCommands: true
      })
        .then(() => {
          if (browserPageId) {
            getBrowserPageIdleDiscard().rearm(browserPageId)
          }
        })
        .catch(() => {})
    }, delayMs)
    unrefTimer(timer)
    this.idleTimers.set(sessionName, timer)
  }
}
