import { BrowserError } from '../../../browser/browser-error'
import { unconfirmedAgentBrowserReply } from '../../../browser/agent-browser/protocol/agent-browser-offline'
import { InstalledRoutes } from '../../../browser/agent-browser/protocol/agent-browser-raw-routes'
import {
  interceptPatterns,
  markLostRoutes,
  applyInterceptPatterns as apply
} from '../../../browser/agent-browser/protocol/agent-browser-intercept'
import { agentBrowserError } from './external-chromium-browser-session'
import type { PageInputSession } from './external-chromium-page-input'

// The helper shares its route definitions across tabs. Only roll back this enable's additions.
export class ExternalChromiumIntercepts {
  private readonly installed = new InstalledRoutes()
  private readonly pending = new Set<string>()

  clear(): void {
    this.installed.complete = true
    this.installed.clear()
    this.pending.clear()
  }

  async enable(
    session: PageInputSession,
    params: Record<string, unknown>
  ): Promise<{ enabled: true; patterns: string[] }> {
    const { patterns, unique } = await interceptPatterns(params.patterns, this.installed)
    const restart = () => agentBrowserError('The browser helper restarted. Retry the command.')
    let dispatched = false
    const run = async (commands: string[][]) => {
      dispatched = false
      let firstStep = 0
      const steps = await session.runSteps(commands, {
        onFreshLaunch: (step) => {
          firstStep = step
        },
        bail: true,
        onDispatch: () => {
          dispatched = true
        }
      })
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
      const unknown = (batch: string[]): void => (dispatched ? batch.forEach(remember) : undefined)
      await apply('route', unique, run, agentBrowserError, remember, undefined, unknown)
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
        const hint = ' Some patterns may still be active. Run orca intercept disable to clear them.'
        throw new BrowserError(failure.code, failure.message + hint, failure.data)
      }
      throw error
    }
    this.pending.clear()
    return { enabled: true, patterns }
  }

  async onFailure(command: readonly string[], error: unknown): Promise<void> {
    if (unconfirmedAgentBrowserReply(error)) {
      await markLostRoutes(command, this.installed)
    }
  }

  record(command: readonly string[], result: unknown, firstStep: number): Promise<void> {
    return this.installed.record(command, result, this.pending, firstStep)
  }
}
