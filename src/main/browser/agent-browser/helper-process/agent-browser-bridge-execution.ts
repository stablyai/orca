import { execFile } from 'node:child_process'
import { routeInterceptPatterns } from '../protocol/agent-browser-intercept'
import type { WebContents } from 'electron'
import { BrowserError } from '../../browser-error'
import { assertTeamAllowsBrowserUse } from '../../browser-team-policy'
import { getActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import { isAgentRpcCaller } from '../../../runtime/rpc/callers/rpc-caller-identity'
import {
  classifyErrorCode,
  isCdpProxyRejectedError,
  isTabClosedTransportError,
  pageUnavailableMessageForSession
} from './agent-browser-command-errors'
import { translateResult } from '../protocol/agent-browser-bridge-result'
import {
  AGENT_BROWSER_BATCH_ARGS,
  agentBrowserBatchInput,
  agentBrowserResultMintsRefs
} from '../protocol/agent-browser-batch-command'
import { AgentBrowserBridgeTabs } from '../session-routing/agent-browser-bridge-tabs'
import { assertRemoteCliBrowserAccess } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import {
  assertExpectedPageUrlForStep,
  runWithoutExpectedPageUrl
} from '../../cdp/input/browser-expected-page-url'
import { ORCA_TAB_SESSION_PREFIX } from '../session-lifecycle/agent-browser-session-name'
import {
  canSkipAgentBrowserSessionReset,
  waitForAgentBrowserSessionExit
} from '../session-lifecycle/agent-browser-session-reset'
import {
  AGENT_BROWSER_CLEANUP_TIMEOUT_MS,
  type AgentBrowserCleanupOptions
} from '../session-lifecycle/agent-browser-cleanup-options'
import type { AgentBrowserExecOptions } from './agent-browser-exec-options'
import type { SessionState } from '../session-lifecycle/agent-browser-session-state'
import type { ResolvedBrowserCommandTarget } from '../session-routing/agent-browser-command-target'

// These act on an element with no pointer input, so the agent cursor is shown on it first.
const ELEMENT_COMMANDS_WITHOUT_POINTER = new Set(['check', 'uncheck', 'select', 'focus'])

export abstract class AgentBrowserBridgeExecution extends AgentBrowserBridgeTabs {
  protected abstract destroySession(
    sessionName: string,
    options?: AgentBrowserCleanupOptions
  ): Promise<void>

  protected abstract runAgentBrowserRaw(
    sessionName: string,
    args: string[],
    execOptions?: AgentBrowserExecOptions
  ): Promise<string>

  protected requireTargetWebContents(target: ResolvedBrowserCommandTarget): WebContents {
    const wc = this.getWebContents(target.webContentsId)
    if (!wc || wc.isDestroyed()) {
      throw this.createPageUnavailableError(`${ORCA_TAB_SESSION_PREFIX}${target.browserPageId}`)
    }
    return wc
  }

  /** The committed URL, then the target of a main-frame navigation that will replace its document. */
  protected livePageUrls(target: ResolvedBrowserCommandTarget): string[] {
    const wc = this.requireTargetWebContents(target)
    const inFlightUrl = this.browserManager.getInFlightNavigationUrl(wc)
    return inFlightUrl === null ? [wc.getURL()] : [wc.getURL(), inFlightUrl]
  }

  /** Idle retirement loses daemon routes and the delta baseline; restore routes when its replacement connects. */
  protected reinitializeIfDaemonIdledOut(session: SessionState): void {
    if (!this.isDaemonIdledOut(session)) {
      return
    }
    session.activeInterceptPatterns.clear()
    session.hasDeltaBaseline = false
  }

  protected assertCommandAdmission(): void {
    if (this.shutdownStarted) {
      throw new BrowserError('browser_owner_unavailable', 'Browser runtime is shutting down')
    }
    if (isAgentRpcCaller(getActiveRpcCaller())) {
      assertTeamAllowsBrowserUse()
    }
  }

  private requireLiveSession(sessionName: string, expected?: SessionState): SessionState {
    const session = this.sessions.get(sessionName)
    if (!session || (expected && expected !== session)) {
      throw this.createPageUnavailableError(sessionName)
    }
    return session
  }

  protected async execAgentBrowser(
    sessionName: string,
    commandArgs: string[],
    execOptions?: AgentBrowserExecOptions
  ): Promise<unknown> {
    const session = this.requireLiveSession(sessionName)

    this.reinitializeIfDaemonIdledOut(session)
    const unroute = commandArgs[0] === 'network' && commandArgs[1] === 'unroute'
    if (!execOptions?.interceptBatch && !unroute && this.pageInterceptPatterns.has(sessionName)) {
      await this.syncInterceptPatterns(sessionName)
      this.requireLiveSession(sessionName, session)
    }

    // The target may disappear while the command waits in the queue.
    if (!this.getWebContents(session.webContentsId)) {
      await this.destroySession(sessionName)
      throw this.createPageUnavailableError(sessionName)
    }

    // Recheck revocation before each helper spawn within a command.
    assertRemoteCliBrowserAccess(session.webContentsId)
    assertExpectedPageUrlForStep()
    session.lastCommandAt = Date.now()

    const pointAtTarget = ELEMENT_COMMANDS_WITHOUT_POINTER.has(commandArgs[0] ?? '')
    if (pointAtTarget) {
      session.proxy.pointAtNextNode(true)
    }
    let stdout: string
    try {
      stdout = await this.runAgentBrowserCommand(sessionName, session, commandArgs, execOptions)
    } finally {
      if (pointAtTarget) {
        session.proxy.pointAtNextNode(false)
      }
    }
    const translated = translateResult(stdout, execOptions)

    if (!translated.ok) {
      throw this.createCommandError(
        sessionName,
        translated.error.message,
        translated.error.code,
        session.webContentsId
      )
    }

    if (agentBrowserResultMintsRefs(translated.result)) {
      const browserPageId = this.resolveTabIdSafe(session.webContentsId)
      if (browserPageId) {
        this.recordRefPage(browserPageId)
      }
    }

    return translated.result
  }

  protected async syncInterceptPatterns(sessionName: string, requested?: string[]): Promise<void> {
    const session = this.requireLiveSession(sessionName)
    const enabled = this.pageInterceptPatterns.get(sessionName) ?? new Set<string>()
    const active = session.activeInterceptPatterns
    const route = (patterns: Iterable<string>, installed?: ReadonlySet<string>) =>
      routeInterceptPatterns(
        patterns,
        (commands) => {
          this.requireLiveSession(sessionName, session)
          return this.execAgentBrowser(sessionName, ['batch', '--bail'], {
            cliArgv: true,
            interceptBatch: true,
            stdinText: agentBrowserBatchInput(...commands)
          })
        },
        (message) => this.createCommandError(sessionName, message, classifyErrorCode(message)),
        (pattern) => {
          this.requireLiveSession(sessionName, session)
          active.add(pattern)
          enabled.add(pattern)
          this.pageInterceptPatterns.set(sessionName, enabled)
        },
        installed
      )
    if (requested) {
      await route(requested)
    }
    if (active.size < enabled.size) {
      // Restore the page's existing routes before the first URL-guarded action.
      try {
        await runWithoutExpectedPageUrl(() => route(enabled, active))
      } catch (error) {
        // Retry missing routes on the next command unless the helper itself was retired.
        if (this.sessions.get(sessionName) !== session) {
          throw error
        }
      }
    }
  }

  private runAgentBrowserCommand(
    sessionName: string,
    session: SessionState,
    commandArgs: string[],
    execOptions?: AgentBrowserExecOptions
  ): Promise<string> {
    const args = ['--session', sessionName]
    // Every invocation must pin CDP ownership or a restarted daemon may launch Chrome.
    // The endpoint carries the proxy token, so it goes through env: argv is visible to other users.
    execOptions = {
      ...execOptions,
      envOverrides: { ...execOptions?.envOverrides, AGENT_BROWSER_CDP: session.cdpEndpoint }
    }
    // A caller's own stdin (eval --stdin) cannot share the pipe with batch input.
    if (!execOptions.cliArgv && execOptions.stdinText === undefined) {
      return this.runAgentBrowserRaw(sessionName, [...args, ...AGENT_BROWSER_BATCH_ARGS], {
        ...execOptions,
        stdinText: agentBrowserBatchInput(commandArgs)
      })
    }
    // Spreading large passthrough argv can exceed V8's argument limit.
    for (const commandArg of commandArgs) {
      args.push(commandArg)
    }
    args.push('--json')
    return this.runAgentBrowserRaw(sessionName, args, execOptions)
  }

  protected createPageUnavailableError(sessionName: string): BrowserError {
    return new BrowserError('browser_tab_not_found', pageUnavailableMessageForSession(sessionName))
  }

  protected async closeStaleAgentBrowserSession(sessionName: string): Promise<void> {
    if (
      canSkipAgentBrowserSessionReset({
        ownsSocketDirectory: this.ownsAgentBrowserSocketDirectory,
        socketDirectory: this.agentBrowserEnv.AGENT_BROWSER_SOCKET_DIR,
        sessionName
      })
    ) {
      return
    }
    await new Promise<void>((resolve, reject) => {
      let child: ReturnType<typeof execFile> | null = null
      let settled = false

      const finish = (error?: Error): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timeout)
        if (error) {
          reject(error)
        } else {
          resolve()
        }
      }

      // Reusing an unverified stale daemon could target an unrelated browser.
      const timeout = setTimeout(() => {
        child?.kill()
        finish(
          new BrowserError(
            'browser_owner_unavailable',
            `Could not reset stale helper session ${sessionName}; retry after agent-browser exits`
          )
        )
      }, STALE_SESSION_CLOSE_TIMEOUT_MS)

      try {
        child = execFile(
          this.agentBrowserBin,
          ['--session', sessionName, 'close'],
          // Hide Windows helper consoles so they cannot take keyboard focus.
          {
            env: this.agentBrowserEnv,
            timeout: STALE_SESSION_CLOSE_TIMEOUT_MS,
            windowsHide: true
          },
          (error) =>
            finish(
              error
                ? new BrowserError(
                    'browser_owner_unavailable',
                    `Could not reset stale helper session ${sessionName}: ${error.message}`
                  )
                : undefined
            )
        )
      } catch (error) {
        finish(
          new BrowserError(
            'browser_owner_unavailable',
            `Could not reset stale helper session ${sessionName}: ${error instanceof Error ? error.message : String(error)}`
          )
        )
      }
    })
    await waitForAgentBrowserSessionExit({
      ownsSocketDirectory: this.ownsAgentBrowserSocketDirectory,
      socketDirectory: this.agentBrowserEnv.AGENT_BROWSER_SOCKET_DIR,
      sessionName
    })
  }

  protected createCommandError(
    sessionName: string,
    message: string,
    fallbackCode: string,
    webContentsId?: number
  ): BrowserError {
    // Connection refusal proves page loss only when the target is also gone.
    if (
      fallbackCode === 'browser_error' &&
      isTabClosedTransportError(message) &&
      this.isSessionTargetClosed(sessionName, webContentsId)
    ) {
      return this.createPageUnavailableError(sessionName)
    }
    if (isCdpProxyRejectedError(message)) {
      // The helper named a proxy endpoint this session no longer serves; start the next command fresh.
      void this.destroySession(sessionName, {
        closeTimeoutMs: AGENT_BROWSER_CLEANUP_TIMEOUT_MS,
        keepQueuedCommands: true
      })
      return new BrowserError(
        'browser_error',
        `The agent-browser helper was refused by Orca's browser proxy (${message}). The helper session was reset; retry the command.`
      )
    }
    return new BrowserError(fallbackCode, message)
  }

  protected isSessionTargetClosed(sessionName: string, webContentsId?: number): boolean {
    const session = this.sessions.get(sessionName)
    if (!session) {
      return true
    }
    const targetWebContentsId = webContentsId ?? session.webContentsId
    return !this.getWebContents(targetWebContentsId)
  }
}

export const STALE_SESSION_CLOSE_TIMEOUT_MS = 3_000
