import { isSameUsageSlot } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { LiveUsageAccountResolver } from '../../providers/accounts/provider-live-usage-accounts'
import type {
  AntigravityChatBilledMethod,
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
    const source = this.state.antigravity
    const method = this.antigravityChatBilledMethod()
    // A provider whose usage is turned off stays off.
    if (!source || !method || !this.isProviderUsageEnabled('antigravity')) {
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

  protected resolveLiveUsageAccount: LiveUsageAccountResolver = () => undefined
  // A refusal is display evidence only. Never refresh the reading used for account selection.
  protected fableLimit?: {
    home: string
    accountId: string
    revision: string | number
    reset: number
    observedAt: number
  }

  setLiveUsageAccountResolver(resolver: LiveUsageAccountResolver): void {
    this.resolveLiveUsageAccount = resolver
  }

  protected observeClaudeFableUsage(fresh: ProviderRateLimits): void {
    const fact = this.fableLimit
    if (
      fact &&
      fresh.status === 'ok' &&
      fresh.fableWeekly &&
      (fresh.fableUsageRequestedAt ?? 0) > fact.observedAt &&
      fresh.usageMetadata?.readingAccount?.runtime === 'host' &&
      fresh.usageMetadata.readingAccount.accountId === fact.accountId &&
      (fresh.fableWeekly.resetsAt ?? fact.reset) >= fact.reset
    ) {
      this.fableLimit = undefined
    }
  }

  protected publishedClaude(): ProviderRateLimits | null {
    const source = this.state.claude
    const fact = this.fableLimit
    if (!fact || !source || fact.reset <= Date.now() || this.claudeFetchTarget.runtime !== 'host') {
      return source
    }
    const slot = this.resolveLiveUsageAccount('claude', fact.home)
    if (
      !slot?.selectedOnHost ||
      slot.account.accountId !== fact.accountId ||
      slot.credentialRevision !== fact.revision ||
      !isSameUsageSlot(source.usageMetadata?.readingAccount, slot.account)
    ) {
      return source
    }
    return { ...source, fableLimitResetAt: fact.reset }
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
    this.queueAccountUsage(
      update.provider === 'claude' && update.accountId === null && this.fableLimit
        ? { ...update, rateLimits: this.publishedClaude() ?? update.rateLimits }
        : update,
      includeLegacyStream
    )
  }

  protected queueAccountUsage(update: AccountUsageUpdate, includeLegacyStream = false): void {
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
