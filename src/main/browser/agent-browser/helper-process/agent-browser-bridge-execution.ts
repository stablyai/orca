import { execFile } from 'node:child_process'
import type { WebContents } from 'electron'
import { BrowserError } from '../../browser-error'
import { viewerOwnsViewport } from '../../cdp/debugger/guest-cdp-command'
import { assertTeamAllowsBrowserUse } from '../../browser-team-policy'
import { getActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import { isAgentRpcCaller } from '../../../runtime/rpc/callers/rpc-caller-identity'
import {
  isCdpProxyRejectedError,
  isTabClosedTransportError,
  pageUnavailableMessageForSession
} from './agent-browser-command-errors'
import {
  agentBrowserOfflineChange,
  unconfirmedOfflineWrite
} from '../protocol/agent-browser-offline'
import { translateResult } from '../protocol/agent-browser-bridge-result'
import {
  AGENT_BROWSER_BATCH_ARGS,
  agentBrowserBatchInput,
  agentBrowserResultMintsRefs
} from '../protocol/agent-browser-batch-command'
import { AgentBrowserBridgeTabs } from '../session-routing/agent-browser-bridge-tabs'
import { assertRemoteCliBrowserAccess } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { assertExpectedPageUrlForStep } from '../../cdp/input/browser-expected-page-url'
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
  protected reinitializeIfDaemonIdledOut(sessionName: string, session: SessionState): void {
    if (!this.isDaemonIdledOut(session)) {
      return
    }
    session.initialized = false
    session.hasDeltaBaseline = false
    if (session.activeInterceptPatterns.length > 0) {
      this.pendingInterceptRestore.set(sessionName, [...session.activeInterceptPatterns])
    }
  }

  protected assertCommandAdmission(): void {
    if (this.shutdownStarted) {
      throw new BrowserError('browser_owner_unavailable', 'Browser runtime is shutting down')
    }
    if (isAgentRpcCaller(getActiveRpcCaller())) {
      assertTeamAllowsBrowserUse()
    }
  }

  // Bind the preset to the helper's current socket without counting the probe as a user command.
  protected async connectDeviceSession(sessionName: string, session: SessionState): Promise<void> {
    const guest = this.getWebContents(session.webContentsId)
    if (!guest || !viewerOwnsViewport(guest)) {
      return
    }
    const strikes = session.consecutiveTimeouts
    const timeoutError = new BrowserError('browser_timeout', 'Device connection timed out')
    try {
      const probe = { timeoutMs: 8000, timeoutError, connectOnly: true }
      await this.execAgentBrowser(sessionName, ['get', 'url'], probe)
    } catch (error) {
      if (error === timeoutError || this.sessions.get(sessionName) !== session) {
        throw error
      }
    }
    session.consecutiveTimeouts = strikes
  }

  protected async execAgentBrowser(
    sessionName: string,
    commandArgs: string[],
    execOptions?: AgentBrowserExecOptions & { connectOnly?: boolean }
  ): Promise<unknown> {
    const session = this.sessions.get(sessionName)
    if (!session) {
      throw this.createPageUnavailableError(sessionName)
    }

    // The target may disappear while the command waits in the queue.
    if (!this.getWebContents(session.webContentsId)) {
      await this.destroySession(sessionName)
      throw this.createPageUnavailableError(sessionName)
    }

    // Recheck revocation before each helper spawn within a command.
    assertRemoteCliBrowserAccess(session.webContentsId)
    assertExpectedPageUrlForStep()
    this.reinitializeIfDaemonIdledOut(sessionName, session)
    session.lastCommandAt = Date.now()

    const managesInterceptRoutes =
      commandArgs[0] === 'network' && (commandArgs[1] === 'route' || commandArgs[1] === 'unroute')

    // Leave pending routes to the actual command instead of starting an unbounded second helper.
    const needsInit = !session.initialized && !execOptions?.connectOnly

    const pointAtTarget = ELEMENT_COMMANDS_WITHOUT_POINTER.has(commandArgs[0] ?? '')
    if (pointAtTarget) {
      session.proxy.pointAtNextNode(true)
    }
    let translated: ReturnType<typeof translateResult>
    try {
      const stdout = await this.runAgentBrowserCommand(
        sessionName,
        session,
        commandArgs,
        execOptions
      )
      translated = translateResult(stdout, execOptions)
    } catch (error) {
      if (await unconfirmedOfflineWrite(commandArgs, error)) {
        session.offline = 'unknown'
      }
      throw error
    } finally {
      if (pointAtTarget) {
        session.proxy.pointAtNextNode(false)
      }
    }

    if (!translated.ok) {
      throw this.createCommandError(
        sessionName,
        translated.error.message,
        translated.error.code,
        session.webContentsId
      )
    }

    session.offline =
      (await agentBrowserOfflineChange(commandArgs, translated.result)) ?? session.offline
    if (agentBrowserResultMintsRefs(translated.result)) {
      const browserPageId = this.resolveTabIdSafe(session.webContentsId)
      if (browserPageId) {
        this.recordRefPage(browserPageId)
      }
    }

    if (needsInit) {
      session.initialized = true

      // Restore routes lost on process swap unless this command reconfigures them.
      const pendingPatterns = managesInterceptRoutes
        ? undefined
        : this.pendingInterceptRestore.get(sessionName)
      if (pendingPatterns && pendingPatterns.length > 0) {
        this.pendingInterceptRestore.delete(sessionName)
        try {
          const urlPattern = pendingPatterns[0] ?? '**/*'
          await this.runAgentBrowserCommand(sessionName, session, ['network', 'route', urlPattern])
          session.activeInterceptPatterns = pendingPatterns
        } catch {
          // Route restoration must not fail an otherwise successful command.
        }
      }
    }

    return translated.result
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
