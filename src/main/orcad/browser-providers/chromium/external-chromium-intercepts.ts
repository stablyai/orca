import { BrowserError } from '../../../browser/browser-error'
import { recordRawRoutes } from '../../../browser/agent-browser/protocol/agent-browser-raw-routes'
import {
  interceptPatterns,
  applyInterceptPatterns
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
    let dispatched = false
    const run = (commands: string[][]) => {
      dispatched = false
      return session.runSteps(commands, {
        bail: true,
        onDispatch: () => {
          dispatched = true
        }
      })
    }
    const remember = (pattern: string): void => {
      if (!this.installed.has(pattern)) {
        this.pending.add(pattern)
        this.installed.add(pattern)
      }
    }
    const rollback = (): Promise<void> =>
      applyInterceptPatterns('unroute', this.pending, run, agentBrowserError, (pattern) => {
        this.installed.delete(pattern)
        this.pending.delete(pattern)
      })
    if (this.pending.size) {
      await rollback()
    }
    try {
      await applyInterceptPatterns(
        'route',
        unique,
        run,
        agentBrowserError,
        remember,
        undefined,
        (batch) => {
          if (dispatched) {
            batch.forEach(remember)
          }
        }
      )
      if (this.installed.size < unique.size) {
        throw agentBrowserError(
          'The browser helper restarted while installing routes. Retry the command.'
        )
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

  record(command: readonly string[], result: unknown, firstStep: number): Promise<void> {
    return recordRawRoutes(command, result, this.installed, this.pending, firstStep)
  }
}
