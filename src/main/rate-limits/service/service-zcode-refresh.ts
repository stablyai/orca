import { RateLimitServiceTargetUsageRead } from './service-target-usage-read'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { ZcodeAdditionalPlans, type ZcodePlanListResolver } from './service-zcode-plans'
import type { InternalRateLimitState, ZcodePlanRateLimitConfig } from './service-types'
import type {
  RateLimitState,
  RuntimeTargetUsageProvider
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
export abstract class RateLimitServiceZcodeRefresh extends RateLimitServiceTargetUsageRead {
  setZcodePlanConfigResolver(
    resolver: () => ZcodePlanRateLimitConfig | Promise<ZcodePlanRateLimitConfig>
  ): void {
    this.zcodeUsage.configResolver = resolver
  }
  private zcodePlanListResolver: ZcodePlanListResolver | null = null
  protected readonly zcodeAdditionalPlans = new ZcodeAdditionalPlans(() => this.pushToRenderer())

  setZcodePlanListResolver(resolver: ZcodePlanListResolver): void {
    this.zcodePlanListResolver = resolver
  }

  override invalidateZcodeCredentialState(): void {
    this.zcodeAdditionalPlans?.invalidate()
    super.invalidateZcodeCredentialState()
  }

  override async refresh(
    displayedAccounts?: readonly RuntimeTargetUsageProvider[],
    options?: { explicit?: boolean }
  ): Promise<RateLimitState> {
    const state = await super.refresh(displayedAccounts, options)
    if (!this.zcodePlanListResolver) {
      return state
    }
    await this.zcodeAdditionalPlans.waitForIdle()
    return this.getState()
  }

  override refreshZcode = async (): Promise<RateLimitState> => {
    await this.fetchZcodeOnly({ force: true })
    if (this.zcodePlanListResolver) {
      await this.zcodeAdditionalPlans.waitForIdle()
    }
    return this.getState()
  }

  protected override updateState(next: InternalRateLimitState): void {
    const previousZcode = this.state.zcode
    super.updateState(next)
    const zcode = this.state.zcode
    if (zcode === providerDisabledUsageSnapshot('zcode')) {
      this.zcodeAdditionalPlans?.invalidate()
      return
    }
    // Secondary plans follow each settled primary read so they share its poll cadence and gating.
    if (zcode && zcode !== previousZcode && zcode.status !== 'fetching') {
      void this.zcodeAdditionalPlans?.sync(this.zcodePlanListResolver)
    }
  }
}
