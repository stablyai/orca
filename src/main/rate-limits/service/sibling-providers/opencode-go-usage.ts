import { isDesktopCoreOwnerBackend } from '#shared/backend/desktop-core-owner-switch'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { ApiKeyFileUnreadableError } from '../../../credentials/api-key-file-unreadable-error'
import { isSecretUnavailableError } from '../../../credentials/protected-secret-async-cache'
import type { OpenCodeGoApiKeyResolution } from '../../providers/opencode-go/opencode-go-api-key-source'
import { applyOpenCodeGoApiKeyErrorFallback } from '../opencode-go-credential-fallback'
import type { OpenCodeGoRateLimitConfig, OpenCodeGoResolvedConfig } from '../service-types'
import { pendingOrDisabledSnapshot, type SiblingProviderHost } from './sibling-provider-host'
import { UsageConfigGeneration } from './usage-config-generation'

export class OpenCodeGoUsage {
  configResolver: (() => OpenCodeGoRateLimitConfig) | null = null
  apiKeyResolver: (() => string | null | Promise<string | null>) | null = null
  apiKeyConfigured = false
  readonly generation = new UsageConfigGeneration()

  constructor(
    private readonly host: Pick<
      SiblingProviderHost,
      | 'applyStalePolicy'
      | 'currentState'
      | 'isProviderUsageEnabled'
      | 'networkProxySettings'
      | 'providerUsageAbortSignal'
      | 'providerUsageGate'
      | 'trackActiveFailureStreak'
      | 'updateState'
      | 'withFetchingStatus'
    >
  ) {}

  async resolveConfig(): Promise<OpenCodeGoResolvedConfig> {
    const config = this.configResolver?.() ?? {
      sessionCookie: '',
      workspaceIdOverride: ''
    }
    try {
      return {
        ...config,
        apiKey: (await this.apiKeyResolver?.()) ?? '',
        apiKeyError: null,
        apiKeyReadSkipped: false
      }
    } catch (error) {
      // Transient key-file failure supplies no verdict; skip this cycle without blaming credentials.
      if (
        error instanceof ApiKeyFileUnreadableError ||
        (isDesktopCoreOwnerBackend() && isSecretUnavailableError(error))
      ) {
        return { ...config, apiKey: '', apiKeyError: null, apiKeyReadSkipped: true }
      }
      // Cookie/store fallback remains usable when the saved key cannot decrypt.
      return {
        ...config,
        apiKey: '',
        apiKeyError:
          'OpenCode Go API key could not be decrypted. Re-enter or clear the key in Settings.',
        apiKeyReadSkipped: false
      }
    }
  }

  noteApiKeyResolution(
    resolution: OpenCodeGoApiKeyResolution,
    config: OpenCodeGoResolvedConfig
  ): void {
    // An undecryptable or briefly unreadable saved key still counts, so the bar stays up.
    this.apiKeyConfigured =
      resolution.status === 'found' || config.apiKeyError !== null || config.apiKeyReadSkipped
  }

  invalidateCredentialState(options: { apiKeyCleared?: boolean } = {}): void {
    this.host.providerUsageGate.clearConfiguredOnlySkipped('opencode-go')
    this.host.providerUsageGate.clearSuspendedReading('opencode-go')
    this.generation.invalidate()
    // Store/env keys survive cookie changes; only clearing the saved override hides its presence.
    if (options.apiKeyCleared) {
      this.apiKeyConfigured = false
    }
    // Invalidate visible and in-flight usage when credentials change.
    this.host.updateState({
      ...this.host.currentState(),
      opencodeGo: pendingOrDisabledSnapshot(this.host, 'opencode-go')
    })
  }

  async runCycle(signal: AbortSignal, options?: { force?: boolean }): Promise<void> {
    if (signal.aborted) {
      return
    }
    if (!options?.force && !this.host.isProviderUsageEnabled('opencode-go')) {
      return
    }
    const opencodeProviderSignal = this.host.providerUsageAbortSignal('opencode-go')
    const opencodeSignal = options?.force
      ? signal
      : AbortSignal.any([signal, opencodeProviderSignal])
    const opencodeGeneration = this.generation.current
    const openCodeGoConfig = await this.resolveConfig()
    if (
      signal.aborted ||
      opencodeGeneration !== this.generation.current ||
      (!options?.force &&
        (opencodeProviderSignal.aborted || !this.host.isProviderUsageEnabled('opencode-go')))
    ) {
      return
    }
    const previousState = this.host.currentState()
    this.host.updateState({
      ...previousState,
      opencodeGo: this.host.withFetchingStatus(previousState.opencodeGo, 'opencode-go')
    })

    const settled: PromiseSettledResult<ProviderRateLimits> =
      await import('../../providers/opencode-go/opencode-go-usage-source-selection')
        .then(({ fetchOpenCodeGoUsage }) =>
          fetchOpenCodeGoUsage({
            settingsApiKey: openCodeGoConfig.apiKey,
            isAgentEnabled: openCodeGoConfig.isAgentEnabled,
            onApiKeyResolved: (resolution) => {
              if (
                opencodeGeneration !== this.generation.current ||
                (!options?.force && opencodeProviderSignal.aborted)
              ) {
                return
              }
              this.noteApiKeyResolution(resolution, openCodeGoConfig)
            },
            cookie: openCodeGoConfig.sessionCookie,
            force: options?.force,
            workspaceIdOverride: openCodeGoConfig.workspaceIdOverride || undefined,
            networkProxySettings: this.host.networkProxySettings(),
            signal: opencodeSignal
          })
        )
        .then(
          (value) => ({ status: 'fulfilled' as const, value }),
          (reason) => ({ status: 'rejected' as const, reason })
        )
    if (
      signal.aborted ||
      opencodeGeneration !== this.generation.current ||
      (!options?.force &&
        (opencodeProviderSignal.aborted || !this.host.isProviderUsageEnabled('opencode-go')))
    ) {
      return
    }
    applyOpenCodeGoApiKeyErrorFallback(settled, false, openCodeGoConfig)
    const opencodeGo: ProviderRateLimits =
      settled.status === 'fulfilled'
        ? settled.value
        : {
            provider: 'opencode-go',
            session: null,
            weekly: null,
            monthly: null,
            updatedAt: Date.now(),
            error: settled.reason instanceof Error ? settled.reason.message : 'Unknown error',
            status: 'error'
          }
    this.host.trackActiveFailureStreak('opencode-go', opencodeGo)
    this.host.updateState({
      ...this.host.currentState(),
      opencodeGo: this.host.applyStalePolicy(opencodeGo, previousState.opencodeGo)
    })
  }
}
