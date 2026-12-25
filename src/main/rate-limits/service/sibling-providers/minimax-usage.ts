import type { MiniMaxRateLimitConfig, MiniMaxResolvedConfig } from '../service-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import { pendingOrDisabledSnapshot, type SiblingProviderHost } from './sibling-provider-host'
import { UsageConfigGeneration } from './usage-config-generation'

export class MiniMaxUsage {
  configResolver: (() => MiniMaxRateLimitConfig | Promise<MiniMaxRateLimitConfig>) | null = null
  readonly generation = new UsageConfigGeneration()

  constructor(
    private readonly host: Pick<
      SiblingProviderHost,
      | 'currentState'
      | 'isProviderUsageEnabled'
      | 'providerUsageGate'
      | 'updateState'
      | 'withFetchingStatus'
    >
  ) {}

  async resolveConfig(): Promise<MiniMaxResolvedConfig> {
    try {
      return {
        config: (await this.configResolver?.()) ?? {
          sessionCookie: '',
          groupId: '',
          models: 'general',
          endpoint: 'overseas',
          apiKey: ''
        },
        error: null
      }
    } catch (error) {
      // Cookie failure affects MiniMax only, not sibling refreshes.
      return {
        config: {
          sessionCookie: '',
          groupId: '',
          models: 'general',
          endpoint: 'overseas',
          apiKey: ''
        },
        error: errorMessage(error)
      }
    }
  }

  invalidateCredentialState(): void {
    this.host.providerUsageGate.clearSuspendedReading('minimax')
    this.host.providerUsageGate.abort('minimax')
    this.generation.invalidate()
    // Clear before an old-cookie fetch can return.
    this.host.updateState({
      ...this.host.currentState(),
      minimax: pendingOrDisabledSnapshot(this.host, 'minimax')
    })
  }
}
