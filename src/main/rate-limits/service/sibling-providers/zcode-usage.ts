import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { resolveZcodePlanCredential } from '../full-cycle-start-state'
import type { ZcodePlanConfigResolver, ZcodePlanResolvedConfig } from '../service-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import { isZcodeUsageCredentialCurrent } from '../../providers/zcode/zcode-usage-credentials'
import { pendingOrDisabledSnapshot, type SiblingProviderHost } from './sibling-provider-host'
import { UsageConfigGeneration } from './usage-config-generation'

export class ZcodeUsage {
  configResolver: ZcodePlanConfigResolver | null = null
  readonly generation = new UsageConfigGeneration()

  constructor(
    private readonly host: Pick<
      SiblingProviderHost,
      | 'applyStalePolicy'
      | 'currentState'
      | 'isProviderUsageEnabled'
      | 'providerUsageAbortSignal'
      | 'providerUsageGate'
      | 'trackActiveFailureStreak'
      | 'updateState'
      | 'withFetchingStatus'
    >
  ) {}

  async resolveConfig(): Promise<ZcodePlanResolvedConfig> {
    try {
      return {
        config: (await this.configResolver?.()) ?? { site: 'zai', apiKey: '' },
        error: null
      }
    } catch (error) {
      // Key decryption failure affects ZCode only, not sibling refreshes.
      return { config: { site: 'zai', apiKey: '' }, error: errorMessage(error) }
    }
  }

  invalidateCredentialState(): void {
    this.host.providerUsageGate.clearConfiguredOnlySkipped('zcode')
    this.host.providerUsageGate.clearSuspendedReading('zcode')
    this.generation.invalidate()
    // Clear before an old-key fetch can return.
    this.host.updateState({
      ...this.host.currentState(),
      zcode: pendingOrDisabledSnapshot(this.host, 'zcode')
    })
  }

  async runCycle(signal: AbortSignal, options?: { force?: boolean }): Promise<void> {
    if (signal.aborted) {
      return
    }
    if (!options?.force && !this.host.isProviderUsageEnabled('zcode')) {
      return
    }
    const zcodeProviderSignal = this.host.providerUsageAbortSignal('zcode')
    const zcodeSignal = options?.force ? signal : AbortSignal.any([signal, zcodeProviderSignal])
    const zcodeGeneration = this.generation.current
    const zcodePlanConfigResult = await this.resolveConfig()
    if (
      signal.aborted ||
      zcodeGeneration !== this.generation.current ||
      (!options?.force &&
        (zcodeProviderSignal.aborted || !this.host.isProviderUsageEnabled('zcode')))
    ) {
      return
    }
    const previousState = this.host.currentState()
    this.host.updateState({
      ...previousState,
      zcode: this.host.withFetchingStatus(previousState.zcode, 'zcode')
    })
    const zcodePlanCredential = resolveZcodePlanCredential(zcodePlanConfigResult)
    const rawZcode: ProviderRateLimits = zcodePlanConfigResult.error
      ? {
          provider: 'zcode',
          session: null,
          weekly: null,
          monthly: null,
          updatedAt: Date.now(),
          error: zcodePlanConfigResult.error,
          status: 'error',
          usageMetadata: { failureKind: 'keychain-unavailable', source: 'web' }
        }
      : await import('../../providers/zcode/zcode-usage-fetcher')
          .then(({ fetchZcodeRateLimits }) =>
            fetchZcodeRateLimits({ signal: zcodeSignal, planCredential: zcodePlanCredential })
          )
          .catch((err): ProviderRateLimits => ({
            provider: 'zcode',
            session: null,
            weekly: null,
            monthly: null,
            updatedAt: Date.now(),
            error: err instanceof Error ? err.message : 'Unknown error',
            status: 'error'
          }))
    if (
      signal.aborted ||
      zcodeGeneration !== this.generation.current ||
      (!options?.force &&
        (zcodeProviderSignal.aborted || !this.host.isProviderUsageEnabled('zcode')))
    ) {
      return
    }
    const zcode = rawZcode
    this.host.trackActiveFailureStreak('zcode', zcode)
    this.host.updateState({
      ...this.host.currentState(),
      zcode:
        zcode.status === 'error' && !isSameZcodeAccount(previousState.zcode, zcode)
          ? zcode
          : this.host.applyStalePolicy(zcode, previousState.zcode)
    })
  }
}

export function isSameZcodeAccount(
  previous: ProviderRateLimits | null,
  reading: ProviderRateLimits
): boolean {
  const account = previous?.usageMetadata?.authProvenance
  return account !== undefined && account === reading.usageMetadata?.authProvenance
}

/** A reading for a plan account that was replaced while it was read must not show its figures. */
export function withCurrentZcodeAccount(reading: ProviderRateLimits): ProviderRateLimits {
  return isZcodeUsageCredentialCurrent(reading)
    ? reading
    : {
        ...reading,
        status: 'unavailable',
        session: null,
        weekly: null,
        monthly: null,
        error: 'ZCode Coding Plan account changed during refresh'
      }
}
