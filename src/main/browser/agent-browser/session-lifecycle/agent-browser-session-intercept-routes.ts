import {
  applyInterceptPatterns as apply,
  interceptPatterns,
  markLostRoutes
} from '../protocol/agent-browser-intercept'
import { InstalledRoutes } from '../protocol/agent-browser-raw-routes'

/** The route state a command started from, since the helper can restart before it answers. */
export type RouteCommand = {
  readonly active: Set<string>
  /** Set only for commands that can change routes. */
  readonly raw?: InstalledRoutes
  readonly pending?: Set<string>
}

/** The request routes one helper session has installed, as far as its replies confirm. */
export class AgentBrowserSessionInterceptRoutes {
  // Replaced, never cleared, when the helper restarts: late replies write to the old set.
  private active = new Set<string>()
  private raw: InstalledRoutes | undefined
  private probeRaw = false
  // New additions whose cleanup still needs confirmation.
  private unconfirmed: Set<string> | undefined
  private restoreOnRead = true

  get needsRawProbe(): boolean {
    return this.probeRaw && Boolean(this.raw?.size)
  }

  get restoresOnRead(): boolean {
    return this.restoreOnRead
  }

  get hasUnconfirmed(): boolean {
    return Boolean(this.unconfirmed?.size)
  }

  isMissing(savedCount: number): boolean {
    return this.active.size < savedCount
  }

  checkPatterns(patterns?: string[]): ReturnType<typeof interceptPatterns> {
    return interceptPatterns(patterns, this.raw)
  }

  beginCommand(changesRoutes: boolean): RouteCommand {
    return {
      active: this.active,
      raw: changesRoutes ? (this.raw ??= new InstalledRoutes('tab')) : undefined,
      pending: this.unconfirmed
    }
  }

  noteLostReply(
    commandArgs: readonly string[],
    { raw, pending }: RouteCommand & { raw: InstalledRoutes }
  ): Promise<void> {
    return markLostRoutes(commandArgs, raw, this.active, pending)
  }

  /** The helper started fresh, so the rules it had before are gone. */
  forgetRawRoutes(): void {
    this.raw?.clear()
  }

  noteAnswered({ active }: RouteCommand): void {
    if (active === this.active) {
      this.probeRaw = false
    }
  }

  distrustAfterRestart({ active, raw }: RouteCommand): void {
    if (active !== this.active) {
      raw?.invalidate()
    }
  }

  forgetConnection(): void {
    // Delayed acknowledgments may still write to the previous connection's set.
    this.restoreOnRead ||= this.active.size > 0
    this.active = new Set()
    this.raw?.invalidate()
    // A route can still land while the socket closes, before its first acknowledgement.
    this.probeRaw = true
  }

  noteRestored(): void {
    this.restoreOnRead = false
  }

  replaceActive(active: Set<string> | undefined, source: Set<string> | undefined): void {
    this.active = active && this.active === source ? active : new Set()
  }

  dropUnconfirmed(): void {
    this.unconfirmed = undefined
  }

  async sync(
    enabled: Set<string>,
    next: Set<string> | undefined,
    run: (commands: string[][], rollback?: boolean) => Promise<unknown>,
    failure: (message: string) => Error
  ): Promise<void> {
    const { active, raw } = this
    const recover = (batch: string[][]): Promise<unknown> => run(batch, true)
    const keepRaw = (p: string): boolean => raw?.confirmed(p) === true
    const cleanup = async (): Promise<void> => {
      if (this.unconfirmed?.size) {
        await apply('unroute', this.unconfirmed, recover, failure, undefined, keepRaw)
        this.unconfirmed = undefined
      }
    }
    await cleanup()
    // A mixed exec batch keeps this reference while replay precedes the actual command.
    const confirmed = next ? new Set<string>() : active
    const additions = new Set<string>()
    const remember = (pattern: string): void => {
      if (!enabled.has(pattern) && !raw?.has(pattern)) {
        additions.add(pattern)
      }
    }
    const confirm = (pattern: string): void => {
      confirmed.add(pattern)
      remember(pattern)
    }
    const isActive = active.has.bind(active)
    try {
      const unknown = (batch: string[]): void => batch.forEach(remember)
      await apply('route', next ?? enabled, run, failure, confirm, isActive, unknown)
      if (next && enabled.size) {
        // Unroute removes every registration of this glob, including the user's raw rules.
        const keep = (p: string) => next.has(p) || keepRaw(p)
        const forget = active.delete.bind(active)
        const lost = (batch: string[]): void => batch.forEach(forget)
        await apply('unroute', enabled, run, failure, forget, keep, lost)
      }
      if (this.active !== active) {
        throw failure('The browser helper restarted while installing routes.')
      }
      this.active = confirmed
    } catch (error) {
      if (next && active.size < enabled.size && this.active === active) {
        const add = active.add.bind(active)
        await apply('route', enabled, recover, failure, add, isActive).catch(() => {})
      }
      if (additions.size) {
        this.unconfirmed = additions
        await cleanup().catch(() => {})
      }
      throw error
    }
  }
}
