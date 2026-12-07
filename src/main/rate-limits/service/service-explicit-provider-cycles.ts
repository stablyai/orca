import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ZCODE_PLAN_SITE_BASE_URLS } from '../../../shared/agent-accounts/usage-credentials/zcode-plan-sites'
import { RateLimitServiceProviderCycles } from './service-provider-cycles'
import { runCopilotOnlyUsageCycle } from './service-copilot-usage-fetch'
import { applyOpenCodeGoApiKeyErrorFallback } from './opencode-go-credential-fallback'
import { runMuseOnlyUsageCycle } from './service-muse-usage-fetch'
import { fetchDeepSeekFromConfig, hashDeepSeekConfig } from './service-deepseek-usage-fetch'
import { settleSiblingProviderResult } from './service-sibling-provider-result'

function hasKnownProvenanceChange(
  previous: ProviderRateLimits | null,
  fresh: ProviderRateLimits
): boolean {
  const previousProvenance = previous?.usageMetadata?.authProvenance
  const freshProvenance = fresh.usageMetadata?.authProvenance
  return (
    previousProvenance !== undefined &&
    freshProvenance !== undefined &&
    previousProvenance !== freshProvenance
  )
}

/** Dedicated single-provider explicit refreshes (used by Settings > Accounts) that bypass hidden-surface gating when forced. */
export abstract class RateLimitServiceExplicitProviderCycles extends RateLimitServiceProviderCycles {
  protected async runFetchCursorOnlyCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<void> {
    if (signal.aborted) {
      return
    }
    if (!options?.force && !this.isProviderUsageEnabled('cursor')) {
      return
    }
    const cursorProviderSignal = this.providerUsageAbortSignal('cursor')
    const cursorSignal = options?.force ? signal : AbortSignal.any([signal, cursorProviderSignal])
    const [{ readCursorAuthSession }, { fetchCursorRateLimits }] = await Promise.all([
      import('../providers/cursor/cursor-auth'),
      import('../providers/cursor/cursor-fetcher')
    ])
    if (
      signal.aborted ||
      (!options?.force && (cursorProviderSignal.aborted || !this.isProviderUsageEnabled('cursor')))
    ) {
      return
    }
    const previousState = this.state
    this.updateState({
      ...previousState,
      cursor: this.withFetchingStatus(previousState.cursor, 'cursor')
    })

    const authReadResult = await readCursorAuthSession({
      retryLinuxKeyringError: options?.force === true
    })
    if (
      signal.aborted ||
      (!options?.force && (cursorProviderSignal.aborted || !this.isProviderUsageEnabled('cursor')))
    ) {
      return
    }
    this.cursorAuthConfigured = authReadResult.status === 'ok'
    const cursor = await fetchCursorRateLimits({
      signal: cursorSignal,
      authReadResult,
      networkProxySettings: this.networkProxySettingsResolver?.(),
      retryLinuxKeyringError: options?.force === true
    }).catch((err): ProviderRateLimits => ({
      provider: 'cursor',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: err instanceof Error ? err.message : 'Unknown error',
      status: 'error'
    }))

    if (
      signal.aborted ||
      (!options?.force && (cursorProviderSignal.aborted || !this.isProviderUsageEnabled('cursor')))
    ) {
      return
    }
    this.trackActiveFailureStreak('cursor', cursor)
    const cursorAccountChanged = hasKnownProvenanceChange(previousState.cursor, cursor)
    this.updateState({
      ...this.state,
      cursor: cursorAccountChanged ? cursor : this.applyStalePolicy(cursor, previousState.cursor)
    })
  }

  protected async runFetchCopilotOnlyCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<void> {
    await runCopilotOnlyUsageCycle(this.copilotUsageHost(), signal, options)
  }

  protected async runFetchMuseOnlyCycle(
    signal: AbortSignal,
    options?: { force?: boolean; allowProbe?: boolean }
  ): Promise<void> {
    await runMuseOnlyUsageCycle(this.museUsageHost(), signal, options)
  }

  protected async runFetchOpenCodeGoOnlyCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<void> {
    if (signal.aborted) {
      return
    }
    if (!options?.force && !this.isProviderUsageEnabled('opencode-go')) {
      return
    }
    const opencodeProviderSignal = this.providerUsageAbortSignal('opencode-go')
    const opencodeSignal = options?.force
      ? signal
      : AbortSignal.any([signal, opencodeProviderSignal])
    const opencodeGeneration = this.opencodeFetchGeneration
    const openCodeGoConfig = await this.resolveOpenCodeGoConfig()
    if (
      signal.aborted ||
      opencodeGeneration !== this.opencodeFetchGeneration ||
      (!options?.force &&
        (opencodeProviderSignal.aborted || !this.isProviderUsageEnabled('opencode-go')))
    ) {
      return
    }
    const previousState = this.state
    this.updateState({
      ...previousState,
      opencodeGo: this.withFetchingStatus(previousState.opencodeGo, 'opencode-go')
    })

    const settled: PromiseSettledResult<ProviderRateLimits> =
      await import('../providers/opencode-go/opencode-go-usage-source-selection')
        .then(({ fetchOpenCodeGoUsage }) =>
          fetchOpenCodeGoUsage({
            settingsApiKey: openCodeGoConfig.apiKey,
            onApiKeyResolved: (resolution) => {
              if (
                opencodeGeneration !== this.opencodeFetchGeneration ||
                (!options?.force && opencodeProviderSignal.aborted)
              ) {
                return
              }
              this.openCodeGoApiKeyConfigured =
                resolution.status === 'found' ||
                openCodeGoConfig.apiKeyError !== null ||
                openCodeGoConfig.apiKeyReadSkipped
            },
            cookie: openCodeGoConfig.sessionCookie,
            force: options?.force,
            workspaceIdOverride: openCodeGoConfig.workspaceIdOverride || undefined,
            networkProxySettings: this.networkProxySettingsResolver?.(),
            signal: opencodeSignal
          })
        )
        .then(
          (value) => ({ status: 'fulfilled' as const, value }),
          (reason) => ({ status: 'rejected' as const, reason })
        )
    if (
      signal.aborted ||
      opencodeGeneration !== this.opencodeFetchGeneration ||
      (!options?.force &&
        (opencodeProviderSignal.aborted || !this.isProviderUsageEnabled('opencode-go')))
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
    this.trackActiveFailureStreak('opencode-go', opencodeGo)
    this.updateState({
      ...this.state,
      opencodeGo: this.applyStalePolicy(opencodeGo, previousState.opencodeGo)
    })
  }

  protected async runFetchZcodeOnlyCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<void> {
    if (signal.aborted) {
      return
    }
    if (!options?.force && !this.isProviderUsageEnabled('zcode')) {
      return
    }
    const zcodeProviderSignal = this.providerUsageAbortSignal('zcode')
    const zcodeSignal = options?.force ? signal : AbortSignal.any([signal, zcodeProviderSignal])
    const zcodeGeneration = this.zcodeFetchGeneration
    const zcodePlanConfigResult = await this.resolveZcodePlanConfig()
    if (
      signal.aborted ||
      zcodeGeneration !== this.zcodeFetchGeneration ||
      (!options?.force && (zcodeProviderSignal.aborted || !this.isProviderUsageEnabled('zcode')))
    ) {
      return
    }
    const previousState = this.state
    this.updateState({
      ...previousState,
      zcode: this.withFetchingStatus(previousState.zcode, 'zcode')
    })
    const zcodePlanApiKey = zcodePlanConfigResult.config.apiKey
    const zcodePlanCredential = zcodePlanApiKey
      ? {
          apiKey: zcodePlanApiKey,
          baseUrl: ZCODE_PLAN_SITE_BASE_URLS[zcodePlanConfigResult.config.site]
        }
      : null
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
      : await import('../providers/zcode/zcode-usage-fetcher')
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
      zcodeGeneration !== this.zcodeFetchGeneration ||
      (!options?.force && (zcodeProviderSignal.aborted || !this.isProviderUsageEnabled('zcode')))
    ) {
      return
    }
    const zcode = rawZcode
    this.trackActiveFailureStreak('zcode', zcode)
    const previousAccount = previousState.zcode?.usageMetadata?.authProvenance
    const currentAccount = zcode.usageMetadata?.authProvenance
    const sameAccount =
      previousAccount !== undefined &&
      currentAccount !== undefined &&
      previousAccount === currentAccount
    this.updateState({
      ...this.state,
      zcode:
        zcode.status === 'error' && !sameAccount
          ? zcode
          : this.applyStalePolicy(zcode, previousState.zcode)
    })
  }

  protected async runFetchDeepSeekOnlyCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<void> {
    if (signal.aborted || (!options?.force && !this.isProviderUsageEnabled('deepseek'))) {
      return
    }
    const providerSignal = this.providerUsageAbortSignal('deepseek')
    const fetchSignal = options?.force ? signal : AbortSignal.any([signal, providerSignal])
    const genAtStart = this.deepseekFetchGeneration
    const resolved = await this.resolveDeepSeekConfig()
    const stillValid = () =>
      !signal.aborted &&
      (options?.force || (!providerSignal.aborted && this.isProviderUsageEnabled('deepseek')))
    if (!stillValid() || genAtStart !== this.deepseekFetchGeneration) {
      return
    }
    const nextHash = hashDeepSeekConfig(resolved)
    const configChanged = nextHash !== this.lastDeepSeekConfigHash
    if (configChanged) {
      this.lastDeepSeekConfigHash = nextHash
      this.deepseekFetchGeneration += 1
    }
    const generation = this.deepseekFetchGeneration
    const previous = this.state.deepseek
    this.updateState({
      ...this.state,
      deepseek: this.withFetchingStatus(configChanged ? null : previous, 'deepseek')
    })
    const settled = await fetchDeepSeekFromConfig(resolved, fetchSignal)
    if (!stillValid() || generation !== this.deepseekFetchGeneration) {
      return
    }
    const deepseek = settleSiblingProviderResult('deepseek', settled)
    this.trackActiveFailureStreak('deepseek', deepseek)
    this.updateState({
      ...this.state,
      deepseek: configChanged ? deepseek : this.applyStalePolicy(deepseek, previous)
    })
  }
}
