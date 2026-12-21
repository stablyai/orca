import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { RateLimitServiceTargetUsageRead } from './service-target-usage-read'
import type { XiaomiMimoRateLimitConfig } from './service-types'

export abstract class RateLimitServiceXiaomiMimo extends RateLimitServiceTargetUsageRead {
  setXiaomiMimoConfigResolver(
    resolver: () => XiaomiMimoRateLimitConfig | Promise<XiaomiMimoRateLimitConfig>
  ): void {
    this.xiaomiMimoCycle.configResolver = resolver
  }

  invalidateXiaomiMimoCredentialState(): void {
    this.providerUsageGate.clearSuspendedReading('xiaomi-mimo')
    this.xiaomiMimoCycle.fetchGeneration += 1
    this.updateState({
      ...this.state,
      xiaomiMimo: this.isProviderUsageEnabled('xiaomi-mimo')
        ? this.withFetchingStatus(null, 'xiaomi-mimo')
        : providerDisabledUsageSnapshot('xiaomi-mimo')
    })
  }
}
