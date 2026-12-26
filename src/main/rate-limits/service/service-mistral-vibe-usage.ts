import { resolveMistralVibeCycleState } from './service-mistral-vibe-usage-fetch'
import type { ActiveReadings } from './active-readings'
import type { FailureBackoff } from './failure-backoff'
import type { FetchCycles } from './fetch-cycles'
import type { ProviderUsageGate } from './provider-usage-gate'
import { withFetchingStatus } from './service-result-policy'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { mistralVibeUsageUnavailable } from '../providers/mistral-vibe/mistral-vibe-usage-response'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export class MistralVibeUsage {
  constructor(
    private readonly deps: {
      readings: ActiveReadings
      gate: ProviderUsageGate
      cycles: FetchCycles
      backoff: FailureBackoff
      isStopped(): boolean
      fetchAll(): Promise<void>
    }
  ) {}
  private mistralUsagePending: Promise<void> | null = null
  private mistralUsageGeneration = 0
  private mistralUsageCancelled = false
  private mistralUsageSource: {
    ownsDefault?: boolean
    accountId: () => string | null
    read: (signal: AbortSignal) => Promise<ProviderRateLimits>
  } | null = null

  readonly setSource = (source: NonNullable<MistralVibeUsage['mistralUsageSource']>): void => {
    this.mistralUsageSource = source
  }

  private hasMistralVibeUsageSource(): boolean {
    return (
      this.mistralUsageSource !== null &&
      (this.mistralUsageSource.ownsDefault !== false || this.mistralAccountId() !== null)
    )
  }

  startCycle(signal: AbortSignal) {
    const { gate, readings, backoff } = this.deps
    const generation = this.mistralUsageGeneration
    const managed = this.hasMistralVibeUsageSource()
    const task = managed ? this.fetchMistralVibeUsage(signal).catch(() => {}) : undefined
    return {
      managed,
      task,
      resolve: (
        settled: Parameters<typeof resolveMistralVibeCycleState>[0]['settled'],
        beforeFetch: ProviderRateLimits | null,
        providerSignal: AbortSignal
      ) =>
        managed || generation !== this.mistralUsageGeneration
          ? this.deps.readings.current.mistralVibe
          : resolveMistralVibeCycleState({
              enabledNow: gate.isEnabled('mistral-vibe'),
              aborted: providerSignal.aborted,
              settled,
              beforeFetch,
              current: readings.current.mistralVibe,
              onSettled: (reading) => backoff.track('mistral-vibe', reading)
            })
    }
  }

  private mistralAccountId(): string | null | undefined {
    try {
      return this.mistralUsageSource?.accountId() ?? null
    } catch {
      // Only a successful lookup may attribute a reading to the system account.
      return undefined
    }
  }

  mistralVibeSnapshot(): Pick<RateLimitState, 'mistralVibe' | 'mistralVibeAuthConfigured'> {
    if (!this.hasMistralVibeUsageSource()) {
      return { mistralVibe: this.deps.readings.current.mistralVibe }
    }
    const accountId = this.mistralAccountId()
    const reading = this.deps.readings.current.mistralVibe
    const mistralVibe =
      reading === providerDisabledUsageSnapshot('mistral-vibe') ||
      (accountId !== undefined &&
        reading?.usageMetadata?.authProvenance === (accountId ?? 'system'))
        ? reading
        : null
    return {
      mistralVibe,
      mistralVibeAuthConfigured:
        accountId != null ||
        mistralVibe?.status === 'ok' ||
        mistralVibe?.usageMetadata?.unsupportedUsage === true
    }
  }

  readonly invalidate = (): void => {
    this.mistralUsageGeneration += 1
    this.deps.gate.clearSuspendedReading('mistral-vibe')
    this.deps.readings.update({
      ...this.deps.readings.current,
      mistralVibe: this.deps.gate.isEnabled('mistral-vibe')
        ? null
        : providerDisabledUsageSnapshot('mistral-vibe')
    })
  }

  async refresh(): Promise<void> {
    await (this.hasMistralVibeUsageSource() ? this.fetchMistralVibeUsage() : this.deps.fetchAll())
  }

  private async fetchMistralVibeUsage(signal?: AbortSignal): Promise<void> {
    if (this.deps.isStopped()) {
      return
    }
    if (this.mistralUsagePending) {
      const generation = this.mistralUsageGeneration
      await this.mistralUsagePending
      if (
        !this.deps.isStopped() &&
        !signal?.aborted &&
        this.deps.gate.isEnabled('mistral-vibe') &&
        (this.mistralUsageCancelled ||
          generation !== this.mistralUsageGeneration ||
          this.deps.readings.current.mistralVibe === null)
      ) {
        await this.fetchMistralVibeUsage(signal)
      }
      return
    }
    if (!this.mistralUsageSource) {
      return
    }
    if (signal?.aborted) {
      return
    }
    if (!this.deps.gate.isEnabled('mistral-vibe')) {
      this.deps.readings.update({
        ...this.deps.readings.current,
        mistralVibe: providerDisabledUsageSnapshot('mistral-vibe')
      })
      return
    }
    const generation = this.mistralUsageGeneration
    const accountId = this.mistralAccountId()
    if (accountId === undefined) {
      this.deps.readings.update({ ...this.deps.readings.current, mistralVibe: null })
      return
    }
    const controller = this.deps.cycles.begin()
    const combined = AbortSignal.any([
      controller.signal,
      this.deps.gate.signal('mistral-vibe'),
      ...(signal ? [signal] : [])
    ])
    const previous =
      this.deps.readings.current.mistralVibe?.usageMetadata?.authProvenance ===
      (accountId ?? 'system')
        ? this.deps.readings.current.mistralVibe
        : null
    this.deps.readings.update({
      ...this.deps.readings.current,
      mistralVibe: withFetchingStatus(previous, 'mistral-vibe')
    })
    this.mistralUsageCancelled = false
    this.mistralUsagePending = (async () => {
      const reading = await this.mistralUsageSource!.read(combined).catch(() => ({
        ...mistralVibeUsageUnavailable(
          'Could not read Mistral Vibe usage. Retry the refresh.',
          'unknown'
        ),
        status: 'error' as const
      }))
      this.mistralUsageCancelled = combined.aborted
      if (generation !== this.mistralUsageGeneration) {
        return
      }
      if (!this.deps.gate.isEnabled('mistral-vibe')) {
        this.deps.readings.update({
          ...this.deps.readings.current,
          mistralVibe: providerDisabledUsageSnapshot('mistral-vibe')
        })
        return
      }
      if (accountId !== this.mistralAccountId()) {
        this.deps.readings.update({ ...this.deps.readings.current, mistralVibe: null })
        return
      }
      if (combined.aborted) {
        this.deps.readings.update({ ...this.deps.readings.current, mistralVibe: previous })
        return
      }
      this.deps.backoff.track('mistral-vibe', reading)
      this.deps.readings.update({
        ...this.deps.readings.current,
        mistralVibe: {
          ...reading,
          usageMetadata: {
            ...reading.usageMetadata,
            authProvenance: accountId ?? 'system'
          }
        }
      })
    })()
    try {
      await this.mistralUsagePending
    } finally {
      this.deps.cycles.finish(controller)
      this.mistralUsagePending = null
    }
  }
}
