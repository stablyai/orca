import { throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import { assertRemoteCliBrowserAccess } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { BrowserError } from '../../browser-error'
import { viewerOwnsViewport } from '../../cdp/debugger/guest-cdp-command'
import { assertExpectedPageUrlForStep } from '../../cdp/input/browser-expected-page-url'
import type { AgentPageQueues } from '../command-queue/agent-page-queues'
import { assertNotInterrupted } from '../command-queue/agent-browser-queued-command'
import {
  AGENT_BROWSER_BATCH_ARGS,
  agentBrowserBatchInput,
  agentBrowserResultMintsRefs
} from '../protocol/agent-browser-batch-command'
import { translateResult } from '../protocol/agent-browser-bridge-result'
import {
  agentBrowserOfflineChange,
  unconfirmedAgentBrowserReply,
  unconfirmedOfflineWrite
} from '../protocol/agent-browser-offline'
import { AGENT_BROWSER_CLEANUP_TIMEOUT_MS } from '../session-lifecycle/agent-browser-cleanup-options'
import type { AgentBrowserSession } from '../session-lifecycle/agent-browser-session'
import type { AgentBrowserSessions } from '../session-lifecycle/agent-browser-sessions'
import type { AgentPageInterceptRoutes } from '../session-lifecycle/agent-page-intercept-routes'
import type { RegisteredBrowserPages } from '../session-routing/registered-browser-pages'
import type { SnapshotRefPages } from '../session-routing/snapshot-ref-pages'
import {
  isCdpProxyRejectedError,
  isTabClosedTransportError,
  pageUnavailableError
} from './agent-browser-command-errors'
import type { AgentBrowserExecOptions } from './agent-browser-exec-options'
import type { AgentBrowserHelperProcess } from './agent-browser-helper-process'

// These act on an element with no pointer input, so the agent cursor is shown on it first.
const ELEMENT_COMMANDS_WITHOUT_POINTER = new Set(['check', 'uncheck', 'select', 'focus'])

type AgentBrowserHelperCommandsHost = {
  sessions: Pick<AgentBrowserSessions, 'destroy' | 'get' | 'requireLive'>
  queues: Pick<AgentPageQueues, 'runningCommand'>
  pages: Pick<RegisteredBrowserPages, 'getWebContents' | 'resolveTabIdSafe'>
  interceptRoutes: Pick<
    AgentPageInterceptRoutes,
    'noteLostDisable' | 'recordExec' | 'restoreMissing'
  >
  refPages: Pick<SnapshotRefPages, 'recordRefPage'>
  helperProcess: Pick<AgentBrowserHelperProcess, 'run'>
}

/** Runs one helper command against a page's session and records what its reply says changed. */
export class AgentBrowserHelperCommands {
  constructor(private readonly host: AgentBrowserHelperCommandsHost) {}

  async connectDeviceSession(sessionName: string, session: AgentBrowserSession): Promise<void> {
    const guest = this.host.pages.getWebContents(session.webContentsId)
    if (!guest || !viewerOwnsViewport(guest) || session.proxy.hasActiveClient()) {
      return
    }
    const missedFrames = session.proxy.missesFrames()
    const strikes = session.consecutiveTimeouts
    const timeoutError = new BrowserError('browser_timeout', 'Device connection timed out')
    try {
      const probe = { timeoutMs: 8000, timeoutError, connectOnly: true }
      await this.exec(sessionName, ['get', 'url'], probe)
      session.restoreTimeoutCount(strikes)
    } catch (error) {
      if (error !== timeoutError) {
        session.restoreTimeoutCount(strikes)
      }
      throw error
    }
    if (missedFrames) {
      await session.proxy.announceFrames().catch(() => {})
    }
    this.host.sessions.requireLive(sessionName, session)
    const currentGuest = this.host.pages.getWebContents(session.webContentsId)
    if (currentGuest && viewerOwnsViewport(currentGuest) && !session.proxy.hasActiveClient()) {
      throw new BrowserError(
        'browser_error',
        'Browser helper did not stay connected for device change'
      )
    }
  }

  async exec(
    sessionName: string,
    commandArgs: string[],
    execOptions?: AgentBrowserExecOptions
  ): Promise<unknown> {
    const session = this.host.sessions.requireLive(sessionName)

    if (!execOptions?.connectOnly && session.proxy.missesFrames()) {
      await this.introduceFrames(sessionName, session, execOptions?.signal)
    }
    const entry = this.host.queues.runningCommand(sessionName)
    if (!execOptions?.interceptStep && !execOptions?.connectOnly) {
      await this.host.interceptRoutes.restoreMissing(
        sessionName,
        session,
        commandArgs,
        execOptions?.signal
      )
      this.host.sessions.requireLive(sessionName, session)
    }
    // The target may disappear while the command waits in the queue.
    if (!this.host.pages.getWebContents(session.webContentsId)) {
      await this.host.sessions.destroy(sessionName)
      throw pageUnavailableError(sessionName)
    }

    if (execOptions?.interceptStep !== 'rollback' && !execOptions?.afterInterruption) {
      assertNotInterrupted(entry)
    }
    // Recheck revocation before each helper spawn within a command.
    assertRemoteCliBrowserAccess(session.webContentsId)
    assertExpectedPageUrlForStep()

    const pointAtTarget = ELEMENT_COMMANDS_WITHOUT_POINTER.has(commandArgs[0] ?? '')
    if (pointAtTarget) {
      session.proxy.pointAtNextNode(true)
    }
    const routeCommand = session.routes.beginCommand(
      !execOptions?.interceptStep && (commandArgs[0] === 'batch' || commandArgs[0] === 'network')
    )
    const { raw: rawRoutes, pending } = routeCommand
    let firstStep = 0
    let translated: ReturnType<typeof translateResult>
    try {
      const stdout = await this.runCommand(sessionName, session, commandArgs, execOptions)
      translated = translateResult(stdout, execOptions, (relaunched, step = 0) => {
        if (!relaunched) {
          session.routes.forgetRawRoutes()
          firstStep = step
        }
      })
    } catch (error) {
      if (rawRoutes && (execOptions?.signal?.aborted || unconfirmedAgentBrowserReply(error))) {
        const disable = !execOptions?.cliArgv && commandArgs[1] === 'unroute'
        if (disable) {
          this.host.interceptRoutes.noteLostDisable(sessionName)
        }
        await session.routes.noteLostReply(commandArgs, { ...routeCommand, raw: rawRoutes })
      }
      if (await unconfirmedOfflineWrite(commandArgs, error)) {
        session.noteOffline('unknown')
      }
      throw error
    } finally {
      if (pointAtTarget) {
        session.proxy.pointAtNextNode(false)
      }
    }

    if (!translated.ok) {
      throw this.commandError(
        sessionName,
        translated.error.message,
        translated.error.code,
        session.webContentsId
      )
    }

    session.routes.noteAnswered(routeCommand)
    if (rawRoutes) {
      await rawRoutes.record(commandArgs, translated.result, pending, firstStep)
      session.routes.distrustAfterRestart(routeCommand)
      if (execOptions?.cliArgv) {
        await this.host.interceptRoutes.recordExec(
          sessionName,
          session,
          commandArgs,
          translated.result,
          routeCommand.active
        )
      }
    }
    session.noteOffline(
      (await agentBrowserOfflineChange(commandArgs, translated.result)) ?? session.offline
    )
    if (agentBrowserResultMintsRefs(translated.result)) {
      const browserPageId = this.host.pages.resolveTabIdSafe(session.webContentsId)
      if (browserPageId) {
        this.host.refPages.recordRefPage(browserPageId)
      }
    }

    return translated.result
  }

  /** Without this the helper sees an empty frame, such as a payment form, until the page is loaded again. */
  private async introduceFrames(
    sessionName: string,
    session: AgentBrowserSession,
    signal?: AbortSignal
  ): Promise<void> {
    const strikes = session.consecutiveTimeouts
    const timeoutError = new BrowserError('browser_timeout', 'Frame introduction timed out')
    session.proxy.framesOwed = false
    try {
      const probe = { timeoutMs: 5000, timeoutError, connectOnly: true, signal }
      await this.exec(sessionName, ['get', 'url'], { ...probe, interceptStep: 'probe' })
      await session.proxy.announceFrames(signal)
    } catch (error) {
      session.restoreTimeoutCount(strikes)
      session.proxy.framesOwed = signal?.aborted === true
      // The command itself reports what is wrong with the page, unless the error ended its session.
      if (!signal?.aborted && this.host.sessions.get(sessionName) !== session) {
        throw error
      }
    }
    throwIfSignalAborted(signal)
    this.host.sessions.requireLive(sessionName, session)
  }

  commandError(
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
      return pageUnavailableError(sessionName)
    }
    if (isCdpProxyRejectedError(message)) {
      // The helper named a proxy endpoint this session no longer serves; start the next command fresh.
      void this.host.sessions.destroy(sessionName, {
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

  private runCommand(
    sessionName: string,
    session: AgentBrowserSession,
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
      return this.host.helperProcess.run(sessionName, [...args, ...AGENT_BROWSER_BATCH_ARGS], {
        ...execOptions,
        stdinText: agentBrowserBatchInput(commandArgs)
      })
    }
    // Keep --json before -- and next to a known flag, never a caller's operand.
    args.unshift('--json')
    // Spreading large passthrough argv can exceed V8's argument limit.
    for (const commandArg of commandArgs) {
      args.push(commandArg)
    }
    return this.host.helperProcess.run(sessionName, args, execOptions)
  }

  private isSessionTargetClosed(sessionName: string, webContentsId?: number): boolean {
    const session = this.host.sessions.get(sessionName)
    if (!session) {
      return true
    }
    const targetWebContentsId = webContentsId ?? session.webContentsId
    return !this.host.pages.getWebContents(targetWebContentsId)
  }
}
