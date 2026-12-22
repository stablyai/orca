import { BrowserError } from '../../../browser/browser-error'
import { unconfirmedAgentBrowserReply } from '../../../browser/agent-browser/protocol/agent-browser-batch-command'
import { recordRawRoutes } from '../../../browser/agent-browser/protocol/agent-browser-raw-routes'
import {
  interceptPatterns,
  forgetUnconfirmedUnroutes,
  applyInterceptPatterns as apply
} from '../../../browser/agent-browser/protocol/agent-browser-intercept'
import { agentBrowserError } from './external-chromium-browser-session'
import type { PageInputSession } from './external-chromium-page-input'

// The helper shares its route definitions across tabs. Only roll back this enable's additions.
export class ExternalChromiumIntercepts {
  private readonly installed = new Set<string>()
  private readonly pending = new Set<string>()

  clear(): void {
    this.installed.clear()
    this.pending.clear()
  }

  async enable(
    session: PageInputSession,
    params: Record<string, unknown>
  ): Promise<{ enabled: true; patterns: string[] }> {
    const { patterns, unique } = await interceptPatterns(params.patterns)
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
        this.installed.add(pattern)
      }
    }
    const rollback = (): Promise<void> =>
      apply('unroute', this.pending, run, agentBrowserError, (pattern) => {
        this.installed.delete(pattern)
        this.pending.delete(pattern)
      })
    if (this.pending.size) {
      await rollback()
    }
    try {
      const unknown = (batch: string[]): void => {
        if (dispatched) {
          batch.forEach(remember)
        }
      }
      await apply('route', unique, run, agentBrowserError, remember, undefined, unknown)
      if (this.installed.size < unique.size) {
        throw restart()
      }
    } catch (error) {
      try {
        await rollback()
      } catch {
        const failure = error instanceof BrowserError ? error : agentBrowserError(String(error))
        throw new BrowserError(
          failure.code,
          `${failure.message} Some patterns may still be active. Run orca intercept disable to clear them.`,
          failure.data
        )
      }
      throw error
    }
    this.pending.clear()
    return { enabled: true, patterns }
  }

  async onFailure(command: readonly string[], error: unknown): Promise<void> {
    if (unconfirmedAgentBrowserReply(error)) {
      await forgetUnconfirmedUnroutes(command, this.installed)
    }
  }

  record(command: readonly string[], result: unknown, firstStep: number): Promise<void> {
    return recordRawRoutes(command, result, this.installed, this.pending, firstStep)
  }
}
