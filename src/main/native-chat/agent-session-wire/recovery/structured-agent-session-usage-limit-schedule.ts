import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import {
  isUsageLimitChatOpen,
  openUsageLimitChats
} from './structured-agent-session-usage-limit-disposition'

type Provider = { retired: boolean }

/** A host opened solely for an empty chat has no continuation work until a provider starts. */
export class UsageLimitContinueSchedule {
  private timer?: ReturnType<typeof setInterval>
  private disposed = false
  private readonly tracked?: Map<string, Provider>

  constructor(
    private readonly deps: Pick<
      UsageLimitContinueDeps,
      'host' | 'sessions' | 'deferUntilProvider' | 'readMigratedSavedCut'
    >,
    private readonly tick: () => Promise<void>,
    private readonly forgetCut: (id: string) => void
  ) {
    if (deps.deferUntilProvider) {
      this.tracked = new Map()
    }
  }

  start(): void {
    if (this.disposed || this.tracked?.size === 0) {
      clearInterval(this.timer)
      this.timer = undefined
    } else if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), 10_000)
      this.timer.unref?.()
    }
  }

  startProvider(id: string): void {
    if (this.tracked && !this.disposed) {
      this.tracked.set(id, { retired: false })
      this.start()
    }
  }

  retireProvider(id: string): void {
    const provider = this.tracked?.get(id)
    if (!provider || this.disposed) {
      return
    }
    provider.retired = true
    // A saved cut can outlive the cache; the retirement callback uses a bounded read.
    void this.deps.readMigratedSavedCut?.(id).then(
      (read) => {
        if (read.kind === 'read' && !read.cut) {
          this.dropRetired(id, provider)
          this.start()
        }
      },
      (error: unknown) =>
        this.deps.host.logger.warn('reading a retired chat usage limit failed', {
          scope: 'usage-limit-continue',
          sessionId: id,
          error
        })
    )
  }

  provider(id: string): Provider | undefined {
    return this.tracked?.get(id)
  }

  dropRetired(id: string, provider: Provider | undefined): void {
    if (provider?.retired && this.tracked?.get(id) === provider) {
      this.tracked.delete(id)
      this.forgetCut(id)
    }
  }

  openChats(): string[] {
    const store = this.deps.host.store
    if (!this.tracked) {
      return openUsageLimitChats(store)
    }
    const open: string[] = []
    for (const [id, provider] of this.tracked) {
      if (isUsageLimitChatOpen(store, id)) {
        open.push(id)
      } else {
        this.dropRetired(id, provider)
      }
    }
    return open
  }

  /** An account change can move a loaded cut's reset time. */
  async publishLoaded(
    readCut: UsageLimitColdCuts['readForSweep'],
    publish: (id: string) => void
  ): Promise<void> {
    for (const id of this.tracked?.keys() ?? this.deps.sessions.keys()) {
      if (this.deps.sessions.has(id)) {
        const cut = await readCut(id)
        if (cut !== 'unreadable' && cut !== null) {
          publish(id)
        }
      }
    }
  }

  settled(): void {
    if (this.tracked) {
      this.start()
    }
  }

  dispose(): void {
    this.disposed = true
    this.tracked?.clear()
    this.start()
  }
}
