import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  antigravityUsageReadsStatusLine,
  normalizeAntigravityUsageSource,
  pickFresherAntigravityReading,
  type AntigravityUsageSource
} from '../../../shared/agent-usage/rate-limits/antigravity-usage-source'
import * as readingFetch from './antigravity-reading-fetch'
import { stampAttributedAntigravityReading } from './antigravity-reading-fetch'
import { RateLimitServiceFetchPolicy } from './service-fetch-policy'
import type { AntigravityUsageSourceResolver } from './service-types'
import { hasWindowsOrPrepaidBalance } from '../../../shared/agent-usage/display/usage-provider-windows'
import { withoutResetWindows } from './service-result-policy'

function readingCompatibleWithSource(
  reading: ProviderRateLimits,
  source: AntigravityUsageSource
): boolean {
  const meta = reading.usageMetadata
  const labels = [meta?.source, ...(meta?.attemptedSources ?? [])].filter(Boolean)
  if (source === 'acp') {
    return !labels.includes('live-session')
  }
  return (
    source === 'both' || (labels.length > 0 && labels.every((label) => label === 'live-session'))
  )
}

function preserveAntigravityRetry(
  reading: ProviderRateLimits,
  previous: ProviderRateLimits | null,
  now: number
): ProviderRateLimits {
  const retryAtMs = previous?.usageMetadata?.retryAtMs
  return retryAtMs !== undefined && retryAtMs > Math.max(now, reading.usageMetadata?.retryAtMs ?? 0)
    ? { ...reading, usageMetadata: { ...reading.usageMetadata, retryAtMs } }
    : reading
}

export abstract class RateLimitServiceAntigravitySource extends RateLimitServiceFetchPolicy {
  protected antigravityUsageSourceResolver: AntigravityUsageSourceResolver | null = null
  protected liveAntigravityUsage: ProviderRateLimits | null = null

  setAntigravityUsageSourceResolver(resolver: AntigravityUsageSourceResolver): void {
    this.antigravityUsageSourceResolver = resolver
  }

  invalidateAntigravityCredentialState(): void {
    this.antigravityFetchGeneration += 1
    this.liveAntigravityUsage = null
    this.updateState({ ...this.state, antigravity: null })
  }

  applyAntigravityUsageSourceChange(source: AntigravityUsageSource): void {
    if (this.antigravityFetchTarget.runtime !== 'host') {
      return
    }
    this.antigravityFetchGeneration += 1
    this.activeFailureStreakByProvider.antigravity = 0
    if (source === 'acp') {
      this.liveAntigravityUsage = null
    }
    const suspended = this.providerUsageGate.peekSuspendedReading('antigravity')
    if (suspended && !readingCompatibleWithSource(suspended, source)) {
      this.providerUsageGate.clearSuspendedReading('antigravity')
    }
    if (!this.isProviderUsageEnabled('antigravity')) {
      return
    }
    if (source === 'statusline') {
      this.updateState({ ...this.state, antigravity: this.antigravityUsageWithoutAcp() })
      return
    }
    if (source === 'acp') {
      if (this.state.antigravity && !readingCompatibleWithSource(this.state.antigravity, source)) {
        this.updateState({ ...this.state, antigravity: null })
      }
      return
    }
    const now = Date.now()
    const live = this.liveAntigravityUsage
      ? withoutResetWindows(this.liveAntigravityUsage, now)
      : null
    if (live && hasWindowsOrPrepaidBalance(live)) {
      const current = this.state.antigravity
        ? withoutResetWindows(this.state.antigravity, now)
        : null
      this.updateState({
        ...this.state,
        antigravity:
          pickFresherAntigravityReading(
            current && hasWindowsOrPrepaidBalance(current) ? current : null,
            live,
            now
          ) ?? live
      })
    }
  }

  protected async runAndApplyAntigravityFetch(options: {
    target: { runtime: 'host' | 'wsl'; wslDistro: string | null }
    source: AntigravityUsageSource
    signal: AbortSignal
    previous: ProviderRateLimits | null
    read: readingFetch.AntigravityAccountRead | null
    targetKey: string
    isStillValid: () => boolean
    attribute: (
      read: readingFetch.AntigravityAccountRead | null,
      raw: ProviderRateLimits
    ) => Promise<ProviderRateLimits | null>
    hasProvenanceChange: (prev: ProviderRateLimits | null, next: ProviderRateLimits) => boolean
    fetchOptions?: readingFetch.AntigravityFetchOptions
  }): Promise<void> {
    const raw = await readingFetch.fetchAntigravityReadingForTarget({
      signal: options.signal,
      beforeUsage: readingFetch.beforeUsage(options.read),
      target: options.target,
      targetKey: options.targetKey,
      source: options.source,
      expectedEmail: options.read?.login?.email,
      previous: options.previous,
      networkProxySettings: this.networkProxySettingsResolver?.(),
      refreshProxy: Boolean(options.fetchOptions?.force),
      isStillValid: options.isStillValid,
      origin: options.fetchOptions?.origin
    })
    if (!raw || !options.isStillValid()) {
      return
    }
    const attributed = await options.attribute(options.read, raw)
    if (!attributed || !options.isStillValid()) {
      return
    }
    const merged = this.mergeWithLiveAntigravityReading(options.target, options.source, attributed)
    this.trackActiveFailureStreak('antigravity', merged)
    this.updateState({
      ...this.state,
      antigravity: options.hasProvenanceChange(options.previous, merged)
        ? merged
        : this.applyStalePolicy(merged, options.previous)
    })
  }

  protected skipHostAntigravityAcpIfStatusLineOnly(
    target: { runtime: 'host' | 'wsl' },
    source: AntigravityUsageSource
  ): boolean {
    if (target.runtime === 'host' && source === 'statusline') {
      this.updateState({ ...this.state, antigravity: this.antigravityUsageWithoutAcp() })
      return true
    }
    return false
  }

  protected mergeWithLiveAntigravityReading(
    target: { runtime: 'host' | 'wsl' },
    source: AntigravityUsageSource,
    incoming: ProviderRateLimits,
    now: number = Date.now()
  ): ProviderRateLimits {
    const live =
      target.runtime === 'host' && source === 'both' && this.liveAntigravityUsage
        ? withoutResetWindows(this.liveAntigravityUsage, now)
        : null
    const chosen =
      live && hasWindowsOrPrepaidBalance(live)
        ? (pickFresherAntigravityReading(incoming, live, now) ?? incoming)
        : incoming
    return preserveAntigravityRetry(chosen, incoming, now)
  }

  protected getAntigravityUsageSource(): AntigravityUsageSource {
    return normalizeAntigravityUsageSource(this.antigravityUsageSourceResolver?.())
  }

  protected antigravityUsageWithoutAcp(now: number = Date.now()): ProviderRateLimits {
    const candidate =
      this.liveAntigravityUsage ??
      (this.state.antigravity && readingCompatibleWithSource(this.state.antigravity, 'statusline')
        ? this.state.antigravity
        : null)
    const current = candidate ? withoutResetWindows(candidate, now) : null
    if (current && hasWindowsOrPrepaidBalance(current)) {
      return current
    }
    return {
      provider: 'antigravity',
      session: null,
      weekly: null,
      updatedAt: now,
      error: 'Waiting for an interactive agy terminal to report usage via status line.',
      status: 'unavailable',
      usageMetadata: {
        source: 'live-session',
        attemptedSources: ['live-session'],
        failureKind: 'cli-unavailable'
      }
    }
  }

  ingestLiveAntigravityRateLimits(reading: ProviderRateLimits): void {
    const source = this.getAntigravityUsageSource()
    const target = this.antigravityFetchTarget
    if (
      target.runtime !== 'host' ||
      !this.isProviderUsageEnabled('antigravity') ||
      !antigravityUsageReadsStatusLine(source)
    ) {
      return
    }
    const signal = this.providerUsageAbortSignal('antigravity')
    const generation = this.antigravityFetchGeneration
    const targetKey = localAccountRuntimeTargetKey(target)
    const isCurrent = () =>
      !signal.aborted &&
      generation === this.antigravityFetchGeneration &&
      localAccountRuntimeTargetKey(this.antigravityFetchTarget) === targetKey
    const current = withoutResetWindows(reading, Date.now())
    if (current.status === 'ok' && !hasWindowsOrPrepaidBalance(current)) {
      return
    }
    const publish = (verified: ProviderRateLimits): ProviderRateLimits => {
      const now = Date.now()
      const priorLive = this.liveAntigravityUsage
        ? withoutResetWindows(this.liveAntigravityUsage, now)
        : null
      const nextLive =
        pickFresherAntigravityReading(
          priorLive && hasWindowsOrPrepaidBalance(priorLive) ? priorLive : null,
          verified,
          now
        ) ?? verified
      this.liveAntigravityUsage = nextLive
      const previous = this.state.antigravity
      const previousCurrent = previous ? withoutResetWindows(previous, now) : null
      const chosen =
        source === 'statusline'
          ? nextLive
          : (pickFresherAntigravityReading(
              previousCurrent && hasWindowsOrPrepaidBalance(previousCurrent)
                ? previousCurrent
                : null,
              nextLive,
              now
            ) ?? nextLive)
      const merged = preserveAntigravityRetry(chosen, previous, now)
      this.activeFailureStreakByProvider.antigravity = 0
      this.updateState({
        ...this.state,
        antigravity: merged
      })
      return merged
    }
    const recorder = this.antigravityAccountUsageRecorder
    if (!recorder || reading.status !== 'ok') {
      publish(current)
      return
    }
    void recorder
      .readSnapshot(target, signal)
      .then(async (snapshot) => {
        if (!isCurrent()) {
          return
        }
        const incomingEmail = reading.usageMetadata?.account?.email?.trim().toLowerCase()
        const loginEmail = snapshot.login?.email?.trim().toLowerCase()
        // Reject a reading from a different account before caching or publishing it.
        if (incomingEmail && loginEmail && incomingEmail !== loginEmail) {
          return
        }
        const verified = withoutResetWindows(current, Date.now())
        if (!hasWindowsOrPrepaidBalance(verified)) {
          return
        }
        const merged = publish(verified)
        if (!snapshot.login) {
          return
        }
        const finish = await recorder.finish(target, snapshot.login, merged, signal)
        if (!finish || !isCurrent()) {
          return
        }
        if (finish.switched) {
          if (this.state.antigravity === merged) {
            this.liveAntigravityUsage = null
            this.updateState({ ...this.state, antigravity: null })
          }
          return
        }
        this.antigravityAccounts = finish.accounts
        if (finish.account && this.state.antigravity === merged) {
          this.updateState({
            ...this.state,
            antigravity: stampAttributedAntigravityReading(merged, target, finish.account)
          })
        } else {
          this.pushToRenderer()
        }
      })
      .catch(() => {})
  }
}
