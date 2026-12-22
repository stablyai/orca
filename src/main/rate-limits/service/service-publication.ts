import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import * as readingFetch from './antigravity-reading-fetch'
import type {
  AntigravityChatBilledMethod,
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AccountUsageUpdate } from '../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import { AccountUsagePublication } from './account-usage-publication'
import { RateLimitServiceReadings } from './service-readings'

export type AccountStreamUsage = { rateLimits: RateLimitState; usageRevision: number }

export abstract class RateLimitServicePublication extends RateLimitServiceReadings {
  protected stateListeners = new Set<(state: AccountStreamUsage) => void>()
  private readonly usageRevisionListeners = new Set<() => void>()
  protected readonly usagePublication = new AccountUsagePublication()
  accountUsageDeltasEnabled = () => false

  setAccountUsageDeltasEnabled(read: () => boolean): void {
    this.accountUsageDeltasEnabled = read
  }

  private savedAntigravityGeneration = 0
  private savedAntigravity: ProviderRateLimits | null = null

  protected publishAntigravityRows(next: AntigravityAccountUsage[], push: boolean): boolean {
    if (
      push &&
      this.savedAntigravityGeneration === this.antigravitySnapshotGeneration &&
      readingFetch.sameAntigravityAccountList(this.antigravityAccounts, next)
    ) {
      return false
    }
    this.antigravityAccounts = next
    this.savedAntigravityGeneration = this.antigravitySnapshotGeneration
    const target = this.antigravityFetchTarget
    const active =
      target.runtime === 'host' && agyProfileRoutingEnabled()
        ? next.find((row) => row.active && row.selected)
        : undefined
    this.savedAntigravity = active?.rateLimits
      ? readingFetch.stampAttributedAntigravityReading(active.rateLimits, target, {
          id: active.accountId,
          email: active.email
        })
      : null
    return true
  }

  private antigravityChatBilledMethod: () => AntigravityChatBilledMethod | undefined = () =>
    undefined
  private billedAntigravity: { source: ProviderRateLimits; published: ProviderRateLimits } | null =
    null

  /** Chats can bill a key or gcloud instead of the account whose plan the windows show. */
  followAntigravityChatBilling(
    read: () => AntigravityChatBilledMethod | undefined,
    onChanged: (listener: () => void) => unknown
  ): void {
    this.antigravityChatBilledMethod = read
    let published = read()
    // A save that keeps the billed source, or a host with usage off, has nothing new to show.
    onChanged(() => {
      const next = read()
      if (next !== published) {
        published = next
        if (this.isProviderUsageEnabled('antigravity')) {
          this.pushToRenderer()
        }
      }
    })
  }

  /** The Antigravity reading clients get. While chats bill a key or gcloud it names that source
   *  and carries no plan windows, which chats don't spend. One object per reading, so
   *  republishing re-renders nothing. */
  protected publishedAntigravity(): ProviderRateLimits | null {
    if (!this.isProviderUsageEnabled('antigravity')) {
      return this.state.antigravity
    }
    const source =
      this.state.antigravity ??
      (this.savedAntigravityGeneration === this.antigravitySnapshotGeneration
        ? this.savedAntigravity
        : null)
    const method = this.antigravityChatBilledMethod()
    if (!source || !method) {
      return source
    }
    const kept = this.billedAntigravity
    if (kept?.source === source && kept.published.usageMetadata?.chatBilledMethod === method) {
      return kept.published
    }
    const published: ProviderRateLimits = {
      provider: 'antigravity',
      session: null,
      weekly: null,
      updatedAt: source.updatedAt,
      error: null,
      status: 'unavailable',
      // Which runtime answered still routes a WSL workspace to this reading.
      usageMetadata: {
        chatBilledMethod: method,
        readingAccount: source.usageMetadata?.readingAccount,
        authProvenance: source.usageMetadata?.authProvenance
      }
    }
    this.billedAntigravity = { source, published }
    return published
  }

  private publicationPending = false
  private publicationInFlight: Promise<void> | null = null
  protected publicationStopped = false
  private usageClaudeGeneration = this.claudeFetchGeneration
  private usageCodexGeneration = this.codexFetchGeneration
  private usageMutationRevision = 0
  private lastSwitchState: readonly unknown[] = []

  cachedAntigravityAccounts() {
    return this.antigravityAccounts
  }

  cachedUsageRevision(): number {
    return this.usageMutationRevision
  }

  onStateChange(listener: (state: AccountStreamUsage) => void): () => void {
    this.stateListeners.add(listener)
    return () => {
      this.stateListeners.delete(listener)
    }
  }

  onUsageChange(listener: Parameters<AccountUsagePublication['subscribe']>[0]): () => void {
    return this.usagePublication.subscribe(listener)
  }

  onUsageRevision(listener: () => void): () => void {
    this.usageRevisionListeners.add(listener)
    return () => this.usageRevisionListeners.delete(listener)
  }

  private bumpUsageRevision(): void {
    this.usageMutationRevision += 1
    if (!this.publicationStopped) {
      for (const listener of this.usageRevisionListeners) {
        try {
          listener()
        } catch {}
      }
    }
  }

  protected abstract getStateForAccountStream(): Promise<AccountStreamUsage>
  protected abstract isProviderUsageEnabled(provider: 'antigravity'): boolean

  protected pushToRenderer(): void {
    const prev = this.lastSwitchState
    const next = [this.state, this.state.claude, this.state.codex, this.antigravityAccounts]
    this.lastSwitchState = next
    // Advance on switchable slot changes or direct cache/roster pushes, not no-change updateState().
    if (
      !prev.length ||
      prev[0] === next[0] ||
      prev[1] !== next[1] ||
      prev[2] !== next[2] ||
      prev[3] !== next[3]
    ) {
      this.bumpUsageRevision()
    }
    if (this.publicationStopped) {
      return
    }
    this.publicationPending = true
    this.schedulePublication()
  }

  protected publishAccountUsage(update: AccountUsageUpdate, includeLegacyStream = false): void {
    if (update.provider === 'claude' || update.provider === 'codex') {
      this.bumpUsageRevision()
    }
    if (!this.accountUsageDeltasEnabled()) {
      if (includeLegacyStream) {
        this.pushToRenderer()
      }
      return
    }
    if (this.publicationStopped || (!this.mainWindow && !this.usagePublication.hasListeners)) {
      return
    }
    this.discardStaleUsage()
    this.usagePublication.queue(update, includeLegacyStream)
    this.schedulePublication()
  }

  protected flushDesktopUsage(): void {
    this.discardStaleUsage()
    if (!this.accountUsageDeltasEnabled()) {
      this.usagePublication.clearDesktop()
    } else if (!this.publicationPending) {
      this.usagePublication.flushDesktop(this.mainWindow)
    }
  }

  private discardStaleUsage(): void {
    if (
      this.usageClaudeGeneration !== this.claudeFetchGeneration ||
      this.usageCodexGeneration !== this.codexFetchGeneration
    ) {
      this.usagePublication.clear()
      this.usageClaudeGeneration = this.claudeFetchGeneration
      this.usageCodexGeneration = this.codexFetchGeneration
    }
  }

  private schedulePublication(): void {
    if (!this.publicationInFlight) {
      this.publicationInFlight = Promise.resolve().then(() => this.publishLatestState())
      void this.publicationInFlight.catch((error: unknown) =>
        console.warn('[rate-limits] Failed to publish usage state', error)
      )
    }
  }

  private async publishLatestState(): Promise<void> {
    try {
      while (
        !this.publicationStopped &&
        (this.publicationPending || this.usagePublication.pending)
      ) {
        this.discardStaleUsage()
        if (!this.publicationPending) {
          if (!this.usagePublication.pending) {
            break
          }
          if (this.accountUsageDeltasEnabled()) {
            this.usagePublication.publish(this.mainWindow)
          } else {
            this.usagePublication.clear()
            this.publicationPending = true
          }
          continue
        }
        this.publicationPending = false
        if (
          !this.stateListeners.size &&
          !this.publishStateToWindows &&
          (!this.mainWindow || this.mainWindow.isDestroyed())
        ) {
          continue
        }
        const claudeGeneration = this.claudeFetchGeneration
        const codexGeneration = this.codexFetchGeneration
        const antigravityGeneration = this.antigravityFetchGeneration
        let state: AccountStreamUsage
        try {
          state = await this.getStateForAccountStream()
        } catch (error) {
          if (
            !this.publicationStopped &&
            (this.publicationPending || this.usagePublication.pending)
          ) {
            continue
          }
          if (!this.publicationStopped) {
            this.flushDesktopUsage()
          }
          throw error
        }
        if (this.publicationStopped) {
          break
        }
        // Usage-only updates can progress, but account switches invalidate snapshot attribution.
        if (
          claudeGeneration !== this.claudeFetchGeneration ||
          codexGeneration !== this.codexFetchGeneration ||
          antigravityGeneration !== this.antigravityFetchGeneration
        ) {
          this.publicationPending = true
          continue
        }
        this.usagePublication.discardCoveredBySnapshot(state.usageRevision)
        for (const listener of this.stateListeners) {
          try {
            listener(state)
          } catch {
            // One failing listener must not interrupt delivery.
          }
        }
        if (this.publishStateToWindows) {
          this.publishStateToWindows(state.rateLimits)
        } else if (this.mainWindow && !this.mainWindow.isDestroyed()) {
          this.mainWindow.webContents.send('rateLimits:update', state.rateLimits)
        }
      }
    } finally {
      this.publicationInFlight = null
    }
  }
}
