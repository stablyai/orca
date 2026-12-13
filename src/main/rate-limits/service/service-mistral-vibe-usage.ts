import { RateLimitServiceFullCyclePreparation } from './service-full-cycle-preparation'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { mistralVibeUsageUnavailable } from '../../mistral-vibe/mistral-vibe-usage-response'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export abstract class RateLimitServiceMistralVibeUsage extends RateLimitServiceFullCyclePreparation {
  private mistralUsagePending: Promise<void> | null = null
  private mistralUsageGeneration = 0
  private mistralUsageCancelled = false
  private mistralUsageSource: {
    accountId: () => string | null
    read: (signal: AbortSignal) => Promise<ProviderRateLimits>
  } | null = null

  setMistralVibeUsageSource(
    source: NonNullable<RateLimitServiceMistralVibeUsage['mistralUsageSource']>
  ): void {
    this.mistralUsageSource = source
  }

  protected hasMistralVibeUsageSource(): boolean {
    return this.mistralUsageSource !== null
  }

  private mistralAccountId(): string | null | undefined {
    try {
      return this.mistralUsageSource?.accountId() ?? null
    } catch {
      // Only a successful lookup may attribute a reading to the system account.
      return undefined
    }
  }

  protected mistralVibeSnapshot(): Pick<
    RateLimitState,
    'mistralVibe' | 'mistralVibeAuthConfigured'
  > {
    const accountId = this.mistralAccountId()
    const reading = this.state.mistralVibe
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

  invalidateMistralVibeUsage(): void {
    this.mistralUsageGeneration += 1
    this.providerUsageGate.clearSuspendedReading('mistral-vibe')
    this.updateState({
      ...this.state,
      mistralVibe: this.isProviderUsageEnabled('mistral-vibe')
        ? null
        : providerDisabledUsageSnapshot('mistral-vibe')
    })
  }

  async refreshMistralVibe(): Promise<RateLimitState> {
    await this.fetchMistralVibeUsage()
    return this.getState()
  }

  protected async fetchMistralVibeUsage(signal?: AbortSignal): Promise<void> {
    if (this.publicationStopped) {
      return
    }
    if (this.mistralUsagePending) {
      const generation = this.mistralUsageGeneration
      await this.mistralUsagePending
      if (
        !this.publicationStopped &&
        !signal?.aborted &&
        this.isProviderUsageEnabled('mistral-vibe') &&
        (this.mistralUsageCancelled ||
          generation !== this.mistralUsageGeneration ||
          this.state.mistralVibe === null)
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
    if (!this.isProviderUsageEnabled('mistral-vibe')) {
      this.updateState({
        ...this.state,
        mistralVibe: providerDisabledUsageSnapshot('mistral-vibe')
      })
      return
    }
    const generation = this.mistralUsageGeneration
    const accountId = this.mistralAccountId()
    if (accountId === undefined) {
      this.updateState({ ...this.state, mistralVibe: null })
      return
    }
    const controller = new AbortController()
    this.activeFetchAbortControllers.add(controller)
    const combined = AbortSignal.any([
      controller.signal,
      this.providerUsageAbortSignal('mistral-vibe'),
      ...(signal ? [signal] : [])
    ])
    const previous =
      this.state.mistralVibe?.usageMetadata?.authProvenance === (accountId ?? 'system')
        ? this.state.mistralVibe
        : null
    this.updateState({
      ...this.state,
      mistralVibe: this.withFetchingStatus(previous, 'mistral-vibe')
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
      if (!this.isProviderUsageEnabled('mistral-vibe')) {
        this.updateState({
          ...this.state,
          mistralVibe: providerDisabledUsageSnapshot('mistral-vibe')
        })
        return
      }
      if (accountId !== this.mistralAccountId()) {
        this.updateState({ ...this.state, mistralVibe: null })
        return
      }
      if (combined.aborted) {
        this.updateState({ ...this.state, mistralVibe: previous })
        return
      }
      this.trackActiveFailureStreak('mistral-vibe', reading)
      this.updateState({
        ...this.state,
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
      this.activeFetchAbortControllers.delete(controller)
      this.mistralUsagePending = null
    }
  }
}
