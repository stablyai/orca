import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import { antigravityAccountUnconfirmedUsage } from '../../../shared/agent-usage/rate-limits/antigravity-unconfirmed-usage'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import type { ActiveReadings } from './active-readings'
import type { AntigravityFetchLane } from './antigravity-fetch-lane'
import * as readingFetch from './antigravity-reading-fetch'
import type { AntigravityUsageAccounts } from './antigravity-usage-accounts'
import type { ExternalUsageService } from './external-usage-service'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { shouldSkipAutomatedFetch, type FailureBackoff } from './failure-backoff'
import type { ProviderUsageGate } from './provider-usage-gate'
import {
  applyStalePolicy,
  hasKnownProvenanceChange,
  withFetchingStatus
} from './service-result-policy'

/** One read of the signed-in Antigravity account, credited to the account that answered. */
export class AntigravityUsageCycle {
  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      backoff: FailureBackoff
      lane: AntigravityFetchLane
      accounts: AntigravityUsageAccounts
      externalUsage?: ExternalUsageService
      networkProxySettings: () => ClaudeUsageProxySettings | undefined
    }
  ) {}

  async run(signal: AbortSignal, options?: readingFetch.AntigravityFetchOptions): Promise<void> {
    const { gate, readings, accounts, lane, backoff } = this.deps
    if (signal.aborted) {
      return
    }
    const allowDisabled = options?.allowDisabled === true
    if (!allowDisabled && !gate.isEnabled('antigravity')) {
      const disabled = providerDisabledUsageSnapshot('antigravity')
      if (readings.current.antigravity !== disabled) {
        readings.set('antigravity', disabled)
      }
      return
    }
    const antigravitySignal = allowDisabled
      ? signal
      : AbortSignal.any([signal, gate.signal('antigravity')])
    if (!options?.force && shouldSkipAutomatedFetch('antigravity', readings.current.antigravity)) {
      return
    }
    const generation = accounts.generation
    const target = accounts.target
    const targetKey = localAccountRuntimeTargetKey(target)
    const previousAntigravity = readings.current.antigravity
    const isStillValid = (): boolean =>
      !antigravitySignal.aborted &&
      (allowDisabled || gate.isEnabled('antigravity')) &&
      accounts.ownsTarget(generation, targetKey)
    lane.startedAt = Date.now()
    const externalRead = await this.readExternal(
      antigravitySignal,
      targetKey,
      isStillValid,
      options
    )
    if (externalRead === 'settled') {
      return
    }
    const read = await this.beginAccountRead(target, antigravitySignal, isStillValid)
    if (!isStillValid() || read === 'unconfirmed') {
      return
    }
    readings.set('antigravity', withFetchingStatus(readings.current.antigravity, 'antigravity'))
    const raw = await readingFetch.fetchAntigravityReadingForTarget({
      signal: antigravitySignal,
      beforeUsage: readingFetch.beforeUsage(read instanceof readingFetch.Unreadable ? null : read),
      target,
      targetKey,
      networkProxySettings: this.deps.networkProxySettings(),
      refreshProxy: Boolean(options?.force),
      isStillValid,
      origin: options?.origin
    })
    if (!raw || !isStillValid()) {
      return
    }
    const antigravity =
      read instanceof readingFetch.Unreadable
        ? readingFetch.unattributedAntigravityReading(raw, target, read)
        : await this.attributeReading(read, raw, options)
    if (!antigravity || !isStillValid()) {
      return
    }
    backoff.track('antigravity', antigravity)
    readings.set(
      'antigravity',
      hasKnownProvenanceChange(previousAntigravity, antigravity)
        ? antigravity
        : applyStalePolicy(antigravity, previousAntigravity)
    )
  }

  /** Settles the reading from the active account's external source unless it is native or falls back. */
  private async readExternal(
    signal: AbortSignal,
    targetKey: string,
    isStillValid: () => boolean,
    options: readingFetch.AntigravityFetchOptions | undefined
  ): Promise<'settled' | 'native'> {
    const { accounts, backoff, readings } = this.deps
    const external = this.deps.externalUsage?.antigravity
    if (!external || !this.deps.externalUsage?.hasAnyExternal('antigravity')) {
      return 'native'
    }
    await external.refresh(accounts.list, { signal, force: options?.force })
    if (!isStillValid()) {
      return 'settled'
    }
    accounts.publish(accounts.list, targetKey)
    const active = accounts.list.find((account) => account.active) ?? null
    const reading = external.readingFor(active)
    if (!reading || (reading.status !== 'ok' && external.fallsBackToNative(active))) {
      return 'native'
    }
    // Why also on failure: a reading left at "fetching" by an account switch must settle.
    backoff.track('antigravity', reading)
    readings.set('antigravity', reading)
    return 'settled'
  }

  private async beginAccountRead(
    target: RateLimitRuntimeTarget,
    signal: AbortSignal,
    isStillValid: () => boolean
  ): Promise<readingFetch.AntigravityAccountRead | 'unconfirmed' | readingFetch.Unreadable | null> {
    const { accounts, backoff, readings } = this.deps
    const recorder = accounts.recorder
    if (!recorder) {
      return null
    }
    const targetKey = localAccountRuntimeTargetKey(target)
    const nameGeneration = accounts.captureNames()
    const snapshotGen = accounts.snapshotGeneration
    const res = await readingFetch.readAntigravitySnapshotDecision(target, targetKey, () =>
      recorder.readSnapshot(target, signal)
    )
    if (!isStillValid()) {
      return null
    }
    if (res.unreadable) {
      return res.unreadable
    }
    if (res.snapshot) {
      accounts.publish(res.snapshot.accounts, targetKey, nameGeneration, snapshotGen)
    }
    if (res.unconfirmed) {
      backoff.track('antigravity', res.unconfirmed)
      readings.set('antigravity', res.unconfirmed)
      return 'unconfirmed'
    }
    return { ...res.snapshot!, target, targetKey, signal, isStillValid, recorder, snapshotGen }
  }

  private async attributeReading(
    read: readingFetch.AntigravityAccountRead | null,
    limits: ProviderRateLimits,
    options?: readingFetch.AntigravityFetchOptions
  ): Promise<ProviderRateLimits | null> {
    const { accounts, gate, readings, lane } = this.deps
    if (!read) {
      return limits
    }
    const { signal, isStillValid, targetKey, snapshotGen } = read
    const nameGeneration = accounts.captureNames()
    const saved = accounts.list.length
    const finish = await readingFetch.finishAccountRead(read, read.target, limits, signal, saved)
    if (!isStillValid() || !finish) {
      return isStillValid() ? limits : null
    }
    accounts.publish(finish.accounts, targetKey, nameGeneration, snapshotGen)
    if (finish.switched) {
      const enabled = gate.isEnabled('antigravity')
      if (enabled && (options?.switchRetry || finish.unconfirmed)) {
        // No retry follows, so settle: a pending row would load forever with refresh disabled.
        return antigravityAccountUnconfirmedUsage(limits.usageMetadata?.authProvenance)
      }
      // Login changed mid-fetch; drop the stale reading and queue one fresh read for the new login.
      accounts.generation += 1
      readings.set('antigravity', accounts.pendingReading(enabled))
      if (enabled) {
        lane.queued = readingFetch.mergeAntigravityQueuedFetch(lane.queued, {
          force: true,
          origin: options?.origin,
          switchRetry: true
        })
      }
      return null
    }
    return readingFetch.stampAttributedAntigravityReading(limits, read.target, finish.account)
  }
}
