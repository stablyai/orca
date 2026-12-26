import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { assertRemoteCliBrowserAccess } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { BrowserError } from '../../browser-error'
import { assertExpectedPageUrlForStep } from '../../cdp/input/browser-expected-page-url'
import {
  assertNotInterrupted,
  type EnqueueTargetedCommandOptions
} from '../command-queue/agent-browser-queued-command'
import type { AgentPageQueues } from '../command-queue/agent-page-queues'
import {
  classifyErrorCode,
  pageUnavailableError
} from '../helper-process/agent-browser-command-errors'
import type { AgentBrowserExecOptions } from '../helper-process/agent-browser-exec-options'
import type { AgentBrowserHelperCommands } from '../helper-process/agent-browser-helper-commands'
import { agentBrowserBatchInput } from '../protocol/agent-browser-batch-command'
import { interceptRecovery, updateRoutesFromExec } from '../protocol/agent-browser-intercept'
import type { ResolvedBrowserCommandTarget } from '../session-routing/agent-browser-command-target'
import type { AgentBrowserSession } from './agent-browser-session'
import type { AgentBrowserSessions } from './agent-browser-sessions'

type AgentPageInterceptRoutesHost = {
  sessions: Pick<AgentBrowserSessions, 'ensure' | 'get' | 'requireLive'>
  queues: Pick<AgentPageQueues, 'runningCommand'>
  exec: AgentBrowserHelperCommands['exec']
  commandError: AgentBrowserHelperCommands['commandError']
}

/** The request routes an agent enabled on each page, kept so a new guest or helper gets them back. */
export class AgentPageInterceptRoutes {
  // Enabled routes belong to the page and outlive any one guest or helper.
  private readonly unconfirmedDisables = new Set<string>()
  private readonly enabledPatterns = new Map<string, Set<string>>()

  constructor(private readonly host: AgentPageInterceptRoutesHost) {}

  hasRoutes(sessionName: string): boolean {
    return this.enabledPatterns.has(sessionName)
  }

  noteLostDisable(sessionName: string): void {
    if (this.enabledPatterns.has(sessionName)) {
      this.unconfirmedDisables.add(sessionName)
    }
  }

  forgetPage(sessionName: string): void {
    this.enabledPatterns.delete(sessionName)
    this.unconfirmedDisables.delete(sessionName)
  }

  forgetAll(): void {
    this.enabledPatterns.clear()
    this.unconfirmedDisables.clear()
  }

  async enable(name: string, patterns?: string[]): Promise<string[]> {
    const session = this.host.sessions.requireLive(name)
    if (session.routes.needsRawProbe) {
      await this.probe(name, session, 'raw')
    }
    const globs = await session.routes.checkPatterns(patterns)
    this.host.sessions.requireLive(name, session)
    await this.sync(name, globs.unique)
    return globs.patterns
  }

  async disable(name: string): Promise<void> {
    const session = this.host.sessions.requireLive(name)
    await this.host.exec(name, ['network', 'unroute'])
    this.replace(name, session, { enabled: new Set() })
  }

  async recordExec(
    name: string,
    session: AgentBrowserSession,
    args: string[],
    result: unknown,
    active: Set<string>
  ): Promise<void> {
    const routes = this.enabledPatterns.get(name)
    if (routes) {
      const check = () => this.host.sessions.requireLive(name, session)
      const keep = await updateRoutesFromExec(args, result, routes, active, check)
      this.replace(name, session, keep, active)
    }
  }

  async restoreMissing(
    sessionName: string,
    session: AgentBrowserSession,
    commandArgs: string[],
    signal?: AbortSignal
  ): Promise<void> {
    if (session.routes.needsRawProbe) {
      const [verb, action] = commandArgs
      if (verb !== 'network' || action !== 'unroute' || commandArgs.length !== 2) {
        await this.probe(sessionName, session, 'raw', signal)
      }
    }
    const savedCount = this.enabledPatterns.get(sessionName)?.size ?? 0
    const missing = session.routes.isMissing(savedCount)
    if (session.routes.hasUnconfirmed || missing) {
      const recovery = await interceptRecovery(commandArgs)
      this.host.sessions.requireLive(sessionName, session)
      if (!recovery) {
        await this.sync(sessionName, undefined, { signal })
      } else if (recovery === 'read' && session.routes.restoresOnRead) {
        await this.probe(sessionName, session, 'restore', signal)
      }
    }
  }

  // Direct navigation and input can skip the helper. Restore inside the URL guard, before delivery.
  async deliverPageCommand<T>(
    sessionName: string,
    target: ResolvedBrowserCommandTarget,
    { pageAction, signal }: EnqueueTargetedCommandOptions,
    deliver: () => Promise<T>
  ): Promise<T> {
    const saved = this.enabledPatterns.get(sessionName)
    if (pageAction && (saved || this.host.sessions.get(sessionName)?.routes.hasUnconfirmed)) {
      const entry = this.host.queues.runningCommand(sessionName)
      throwIfSignalAborted(signal)
      await waitForPromiseWithSignal(
        this.host.sessions.ensure(sessionName, target.browserPageId, target.webContentsId),
        signal
      )
      const session = this.host.sessions.requireLive(sessionName)
      if (session.webContentsId !== target.webContentsId) {
        throw pageUnavailableError(sessionName)
      }
      if (session.routes.hasUnconfirmed || session.routes.isMissing(saved?.size ?? 0)) {
        throwIfSignalAborted(signal)
        await this.sync(sessionName, undefined, { signal })
        this.host.sessions.requireLive(sessionName, session)
      }
      assertNotInterrupted(entry)
      assertRemoteCliBrowserAccess(target.webContentsId)
      assertExpectedPageUrlForStep()
    }
    return deliver()
  }

  // A best-effort probe must not count as a second timeout for the requested command.
  private async probe(
    name: string,
    session: AgentBrowserSession,
    mode: 'raw' | 'restore',
    signal?: AbortSignal
  ): Promise<void> {
    const strikes = session.consecutiveTimeouts
    const options = {
      signal,
      timeoutMs: 10_000,
      timeoutError: new BrowserError('browser_timeout', 'Route check timed out')
    }
    try {
      // A failed command could consume the only reply identifying a fresh daemon.
      await (mode === 'raw'
        ? this.host.exec(name, ['get', 'url'], { ...options, interceptStep: 'probe' })
        : this.sync(name, undefined, options))
    } catch {
      // Keep unconfirmed routes protected, but let the requested command try the connection.
      throwIfSignalAborted(signal)
    } finally {
      session.restoreTimeoutCount(strikes)
    }
    this.host.sessions.requireLive(name, session)
  }

  private async sync(
    key: string,
    next?: Set<string>,
    options?: Pick<AgentBrowserExecOptions, 'signal' | 'timeoutMs' | 'timeoutError'>
  ): Promise<void> {
    const session = this.host.sessions.requireLive(key)
    const assertCurrent = () => this.host.sessions.requireLive(key, session)
    if (this.unconfirmedDisables.has(key)) {
      if (!next) {
        return
      }
      throw new BrowserError('browser_error', 'Unconfirmed disable. Retry orca intercept disable.')
    }
    const enabled = this.enabledPatterns.get(key) ?? new Set<string>()
    const entry = this.host.queues.runningCommand(key)
    const run = (commands: string[][], rollback = false): Promise<unknown> => {
      assertCurrent()
      throwIfSignalAborted(options?.signal)
      assertNotInterrupted(rollback ? undefined : entry)
      return this.host.exec(key, ['batch', '--bail'], {
        ...options,
        cliArgv: true,
        interceptStep: rollback ? 'rollback' : 'sync',
        stdinText: agentBrowserBatchInput(...commands)
      })
    }
    const prefix = 'Routes may be incomplete. Retry or run orca intercept disable. '
    const commandError = (message: string) =>
      this.host.commandError(key, prefix + message, classifyErrorCode(message))
    await session.routes.sync(enabled, next, run, commandError)
    assertCurrent()
    session.routes.noteRestored()
    if (next) {
      this.enabledPatterns.set(key, next)
    }
  }

  private replace(
    name: string,
    session: AgentBrowserSession,
    { enabled, active, cleared }: { enabled: Set<string>; active?: Set<string>; cleared?: boolean },
    source?: Set<string>
  ): void {
    this.host.sessions.requireLive(name, session)
    session.routes.replaceActive(active, source)
    if (enabled.size) {
      this.enabledPatterns.set(name, enabled)
    } else {
      if (!source) {
        session.routes.dropUnconfirmed()
      }
      this.enabledPatterns.delete(name)
    }
    if (!enabled.size || cleared || active?.size === enabled.size) {
      this.unconfirmedDisables.delete(name)
    }
  }
}
