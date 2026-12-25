import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import {
  classifyErrorCode,
  pageUnavailableMessageForSession
} from '../helper-process/agent-browser-command-errors'
import { agentBrowserBatchInput } from '../protocol/agent-browser-batch-command'
import { syncPageRoutes } from '../protocol/agent-browser-page-routes'
import type { SessionState } from './agent-browser-session-state'
import { BrowserError } from '../../browser-error'
import {
  interceptPatterns,
  interceptRecovery,
  updateRoutesFromExec
} from '../protocol/agent-browser-intercept'
import { AgentBrowserBridgeTabs } from '../session-routing/agent-browser-bridge-tabs'
import type { AgentBrowserExecOptions } from '../helper-process/agent-browser-exec-options'
import type { QueuedCommand } from '../command-queue/agent-browser-queued-command'

export abstract class AgentBrowserBridgeRoutes extends AgentBrowserBridgeTabs {
  // Enabled routes belong to the page and outlive any one guest or helper.
  protected readonly unconfirmedDisables = new Set<string>()
  protected readonly pageInterceptPatterns = new Map<string, Set<string>>()

  protected abstract execAgentBrowser(
    name: string,
    args: string[],
    options?: AgentBrowserExecOptions
  ): Promise<unknown>

  protected abstract createCommandError(name: string, message: string, code: string): BrowserError

  protected assertNotInterrupted(entry: QueuedCommand | undefined): void {
    if (entry?.interrupted) {
      throw new BrowserError('browser_dialog_opened', 'A dialog interrupted this command')
    }
  }

  protected createPageUnavailableError(sessionName: string): BrowserError {
    return new BrowserError('browser_tab_not_found', pageUnavailableMessageForSession(sessionName))
  }

  protected requireLiveSession(sessionName: string, expected?: SessionState): SessionState {
    const session = this.sessions.get(sessionName)
    if (!session || (expected && expected !== session)) {
      throw this.createPageUnavailableError(sessionName)
    }
    return session
  }

  // A best-effort probe must not count as a second timeout for the requested command.
  private async probeRoutes(
    name: string,
    session: SessionState,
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
        ? this.execAgentBrowser(name, ['get', 'url'], { ...options, interceptStep: 'probe' })
        : this.syncRoutes(name, undefined, options))
    } catch {
      // Keep unconfirmed routes protected, but let the requested command try the connection.
      throwIfSignalAborted(signal)
    } finally {
      session.consecutiveTimeouts = strikes
    }
    this.requireLiveSession(name, session)
  }

  protected async enableRoutes(name: string, patterns?: string[]): Promise<string[]> {
    const session = this.requireLiveSession(name)
    if (session.probeRawRoutes && session.rawRoutes?.size) {
      await this.probeRoutes(name, session, 'raw')
    }
    const globs = await interceptPatterns(patterns, session.rawRoutes)
    this.requireLiveSession(name, session)
    await this.syncRoutes(name, globs.unique)
    return globs.patterns
  }

  protected async disableRoutes(name: string): Promise<void> {
    const session = this.requireLiveSession(name)
    await this.execAgentBrowser(name, ['network', 'unroute'])
    this.replaceRoutes(name, session, { enabled: new Set() })
  }

  protected async recordExecRoutes(
    name: string,
    session: SessionState,
    args: string[],
    result: unknown,
    active: Set<string>
  ): Promise<void> {
    const routes = this.pageInterceptPatterns.get(name)
    if (routes) {
      const check = () => this.requireLiveSession(name, session)
      const keep = await updateRoutesFromExec(args, result, routes, active, check)
      this.replaceRoutes(name, session, keep, active)
    }
  }

  protected async restoreMissingRoutes(
    sessionName: string,
    session: SessionState,
    commandArgs: string[],
    signal?: AbortSignal
  ): Promise<void> {
    if (session.probeRawRoutes && session.rawRoutes?.size) {
      const [verb, action] = commandArgs
      if (verb !== 'network' || action !== 'unroute' || commandArgs.length !== 2) {
        await this.probeRoutes(sessionName, session, 'raw', signal)
      }
    }
    const savedCount = this.pageInterceptPatterns.get(sessionName)?.size ?? 0
    const missing = session.activeInterceptPatterns.size < savedCount
    if (session.unconfirmedRoutes?.size || missing) {
      const recovery = await interceptRecovery(commandArgs)
      this.requireLiveSession(sessionName, session)
      if (!recovery) {
        await this.syncRoutes(sessionName, undefined, { signal })
      } else if (recovery === 'read' && session.restoreOnRead) {
        await this.probeRoutes(sessionName, session, 'restore', signal)
      }
    }
  }

  // The socket can turn over between dispatch and reply, even during a single batch.
  protected forgetHelperState(name: string, proxy: SessionState['proxy']): void {
    const session = this.sessions.get(name)
    if (session?.proxy === proxy) {
      // Delayed acknowledgments may still write to the previous connection's set.
      session.restoreOnRead ||= session.activeInterceptPatterns.size > 0
      session.activeInterceptPatterns = new Set()
      session.rawRoutes?.invalidate()
      // A route can still land while the socket closes, before its first acknowledgement.
      session.probeRawRoutes = true
      session.hasDeltaBaseline = false
    }
  }

  protected async syncRoutes(
    key: string,
    next?: Set<string>,
    options?: Pick<AgentBrowserExecOptions, 'signal' | 'timeoutMs' | 'timeoutError'>
  ): Promise<void> {
    const session = this.requireLiveSession(key)
    const assertCurrent = () => this.requireLiveSession(key, session)
    if (this.unconfirmedDisables.has(key)) {
      if (!next) {
        return
      }
      throw new BrowserError('browser_error', 'Unconfirmed disable. Retry orca intercept disable.')
    }
    const enabled = this.pageInterceptPatterns.get(key) ?? new Set<string>()
    const entry = this.processingQueues.get(key)
    const run = (commands: string[][], rollback = false): Promise<unknown> => {
      assertCurrent()
      throwIfSignalAborted(options?.signal)
      this.assertNotInterrupted(rollback ? undefined : entry)
      return this.execAgentBrowser(key, ['batch', '--bail'], {
        ...options,
        cliArgv: true,
        interceptStep: rollback ? 'rollback' : 'sync',
        stdinText: agentBrowserBatchInput(...commands)
      })
    }
    const prefix = 'Routes may be incomplete. Retry or run orca intercept disable. '
    const commandError = (message: string) =>
      this.createCommandError(key, prefix + message, classifyErrorCode(message))
    await syncPageRoutes(session, enabled, next, run, commandError)
    assertCurrent()
    session.restoreOnRead = false
    if (next) {
      this.pageInterceptPatterns.set(key, next)
    }
  }

  protected replaceRoutes(
    name: string,
    session: SessionState,
    { enabled, active, cleared }: { enabled: Set<string>; active?: Set<string>; cleared?: boolean },
    source?: Set<string>
  ): void {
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
    if (!enabled.size || cleared || active?.size === enabled.size) {
      this.unconfirmedDisables.delete(name)
    }
  }
}
