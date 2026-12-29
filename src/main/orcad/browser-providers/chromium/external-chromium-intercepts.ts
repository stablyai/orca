import { AGENT_BROWSER_EXEC_TIMEOUT_MS } from '../../../browser/agent-browser/helper-process/agent-browser-exec-options'
import { AGENT_BROWSER_CLEANUP_TIMEOUT_MS } from '../../../browser/agent-browser/session-lifecycle/agent-browser-cleanup-options'
import { runExternalChromiumWithinBudget } from './external-chromium-command-budget'
import { BrowserError } from '../../../browser/browser-error'
import { unconfirmedAgentBrowserReply } from '../../../browser/agent-browser/protocol/agent-browser-offline'
import { InstalledRoutes } from '../../../browser/agent-browser/protocol/agent-browser-raw-routes'
import * as rules from '../../../browser/agent-browser/protocol/agent-browser-intercept'
import { agentBrowserError } from './external-chromium-browser-session'
import type { PageInputSession } from './external-chromium-page-input'

// The helper shares its route definitions across tabs. Only roll back this enable's additions.
export class ExternalChromiumIntercepts {
  private readonly installed = new InstalledRoutes('all-tabs')
  private readonly pending = new Set<string>()
  // Rule definitions are shared, but the helper activates interception on the current target.
  private last?: { targetId: string; patterns: Set<string> }

  clear(): void {
    this.last = undefined
    this.installed.complete = true
    this.installed.clear()
    this.pending.clear()
  }

  async enable(
    session: PageInputSession,
    params: Record<string, unknown>,
    targetId?: string
  ): Promise<{ enabled: true; patterns: string[] }> {
    const deadline = Date.now() + AGENT_BROWSER_EXEC_TIMEOUT_MS
    const { applyInterceptPatterns: apply } = rules
    const { patterns, unique } = await rules.interceptPatterns(params.patterns, this.installed)
    const previous = this.last
    this.last = undefined
    const restart = () => agentBrowserError('The browser helper restarted. Retry the command.')
    let dispatched = false
    const run = async (commands: string[][], until = deadline) => {
      dispatched = false
      let firstStep = 0
      const steps = await runExternalChromiumWithinBudget(
        until,
        'Browser interception',
        (options) =>
          session.runSteps(commands, {
            ...options,
            onFreshLaunch: (step) => {
              firstStep = step
            },
            bail: true,
            onDispatch: () => {
              dispatched = true
            }
          })
      )
      if (firstStep) {
        throw restart()
      }
      return steps
    }
    const remember = (pattern: string): void => {
      if (!this.installed.has(pattern)) {
        this.pending.add(pattern)
        this.installed.set(pattern, this.installed.generation)
      }
    }
    const rollback = (): Promise<void> =>
      apply('unroute', this.pending, run, agentBrowserError, (pattern) => {
        this.installed.delete(pattern)
        this.pending.delete(pattern)
      })
    try {
      await rollback()
      const unknown = (batch: string[]): void => {
        if (dispatched) {
          for (const pattern of batch) {
            if (this.installed.complete) {
              remember(pattern)
            } else {
              this.installed.uncertain(pattern)
            }
          }
        }
      }
      await apply(
        'route',
        unique,
        (commands) => run(commands, deadline - AGENT_BROWSER_CLEANUP_TIMEOUT_MS),
        agentBrowserError,
        remember,
        previous && previous.targetId === targetId
          ? (pattern) => previous.patterns.has(pattern) && this.installed.has(pattern)
          : undefined,
        unknown
      )
      if (this.installed.size < unique.size) {
        throw restart()
      }
    } catch (error) {
      // An inherited daemon may already have the same raw routes. Unroute removes them too.
      const inherited = !this.installed.complete && (dispatched || this.pending.size)
      if (inherited) {
        this.pending.clear()
      }
      if (inherited || (await rollback().catch(() => true))) {
        const failure = error instanceof BrowserError ? error : agentBrowserError(String(error))
        const hint =
          ' Some patterns may still be active. orca intercept disable clears all rules across tabs, including earlier rules.'
        throw new BrowserError(failure.code, failure.message + hint, failure.data)
      }
      throw error
    }
    this.pending.clear()
    if (targetId) {
      this.last = { targetId, patterns: unique }
    }
    return { enabled: true, patterns }
  }

  async onFailure(command: readonly string[], error: unknown): Promise<void> {
    this.last = undefined
    if (unconfirmedAgentBrowserReply(error)) {
      await rules.markLostRoutes(command, this.installed, undefined, this.pending)
    }
  }

  record(command: readonly string[], result: unknown, firstStep: number): Promise<void> {
    this.last = undefined
    return this.installed.record(command, result, this.pending, firstStep)
  }
}
