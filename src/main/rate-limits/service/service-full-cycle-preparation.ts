import { antigravityUsageDisabledSnapshot } from '../providers/antigravity/antigravity-usage-snapshot'
import { ZCODE_PLAN_SITE_BASE_URLS } from '../../../shared/agent-accounts/usage-credentials/zcode-plan-sites'
import { createHash } from 'node:crypto'
import { RateLimitServiceAntigravityAccounts } from './service-antigravity-accounts'
import type { FetchAllCyclePrepared } from './full-cycle-prepared'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export abstract class RateLimitServiceFullCyclePreparation extends RateLimitServiceAntigravityAccounts {
  protected async prepareFetchAllCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<FetchAllCyclePrepared | null> {
    if (signal.aborted) {
      return null
    }
    const credentialGenerations = this.captureCredentialGenerations()
    // Capture identities before awaits so a switch cannot reattribute the old credentials.
    const claudeTarget = this.claudeFetchTarget
    const claudeGeneration = this.claudeFetchGeneration
    const claudeAuthPreparation = await this.claudeAuthPreparationResolver?.(claudeTarget)
    if (signal.aborted) {
      return null
    }
    this.rememberClaudeAuthSnapshot(claudeAuthPreparation, claudeGeneration, claudeTarget)
    const claudeProvenance = claudeAuthPreparation?.provenance ?? 'system'
    const codexTarget = this.codexFetchTarget
    const codexGeneration = this.codexFetchGeneration
    // Gate only Codex, never siblings, when its runtime is skipped (#STA-4422).
    const codexHome = await this.resolveCodexHome(codexTarget)
    const antigravityFetchAllowed =
      (this.antigravityUsageEnabledResolver?.() ?? true) &&
      (options?.force || !this.shouldSkipAutomatedFetch('antigravity', this.state.antigravity))
    const antigravityGeneration = this.antigravityFetchGeneration
    const antigravityTarget = this.antigravityFetchTarget
    const recorder = antigravityFetchAllowed ? this.antigravityAccountUsageRecorder : null
    const antigravityReadPromise = recorder
      ? this.beginAntigravityAccountRead(recorder)
      : Promise.resolve(null)
    const antigravityFetchPromise = antigravityFetchAllowed
      ? Promise.all([
          antigravityReadPromise,
          import('../providers/antigravity/antigravity-usage-fetcher')
        ])
          .then(([antigravityRead, { fetchAntigravityRateLimits }]) =>
            fetchAntigravityRateLimits({
              signal,
              target: antigravityTarget,
              networkProxySettings: this.networkProxySettingsResolver?.()
            }).then((limits) =>
              this.attributeAntigravityReading(antigravityRead, antigravityGeneration, limits)
            )
          )
          .then(
            (value) => ({ status: 'fulfilled', value }) as const,
            (reason) => ({ status: 'rejected', reason }) as const
          )
      : null
    const codexFetchGated = codexHome.skip
    const codexHomePath = codexHome.homePath
    const codexProvenance = codexFetchGated
      ? null
      : this.getCodexProvenance(codexTarget, codexHomePath)
    const openCodeGoConfig = await this.resolveOpenCodeGoConfig()
    const cookie = openCodeGoConfig.sessionCookie
    const workspaceIdOverride = openCodeGoConfig.workspaceIdOverride
    const openCodeGoApiKey = openCodeGoConfig.apiKey
    const openCodeGoApiKeyError = openCodeGoConfig.apiKeyError
    const openCodeGoApiKeyReadSkipped = openCodeGoConfig.apiKeyReadSkipped
    const miniMaxConfigResult = await this.resolveMiniMaxConfig()
    const miniMaxCookie = miniMaxConfigResult.config.sessionCookie
    const miniMaxGroupId = miniMaxConfigResult.config.groupId
    const miniMaxModels = miniMaxConfigResult.config.models
    const miniMaxEndpoint = miniMaxConfigResult.config.endpoint
    const miniMaxApiKey = miniMaxConfigResult.config.apiKey
    const zcodePlanConfigResult = await this.resolveZcodePlanConfig()
    const { readGrokAuthSession } = await import('../providers/grok/grok-auth')
    if (signal.aborted) {
      return null
    }
    if (
      claudeGeneration !== this.claudeFetchGeneration ||
      codexGeneration !== this.codexFetchGeneration ||
      !this.credentialGenerationsMatch(credentialGenerations)
    ) {
      // Retry through the existing queue with current account homes and credentials.
      this.fullFetchQueued ??= { force: options?.force ?? false }
      return null
    }
    // Preserve live usage received while credentials were loading.
    const previousState = this.state
    const codexStateBeforeFetch =
      previousState.codex?.status === 'fetching' ? null : previousState.codex
    const grokAuthReadResult = readGrokAuthSession()
    this.grokAuthConfigured = grokAuthReadResult.status === 'ok'
    // Config changes discard old-account usage; hash credentials because only identity changes matter.
    const apiKeyFingerprint = openCodeGoApiKey
      ? createHash('sha256').update(openCodeGoApiKey).digest('hex')
      : ''
    const currentConfigHash = `${cookie}|${workspaceIdOverride}|${apiKeyFingerprint}|${openCodeGoApiKeyError ?? ''}`
    const opencodeConfigChanged = currentConfigHash !== this.lastOpencodeConfigHash
    if (opencodeConfigChanged) {
      this.lastOpencodeConfigHash = currentConfigHash
      this.opencodeFetchGeneration += 1
    }
    const opencodeGeneration = this.opencodeFetchGeneration
    const currentMiniMaxConfigHash = `${miniMaxCookie}|${miniMaxGroupId}|${miniMaxModels}|${miniMaxEndpoint}|${miniMaxApiKey}|${miniMaxConfigResult.error ?? ''}`
    const miniMaxConfigChanged = currentMiniMaxConfigHash !== this.lastMiniMaxConfigHash
    if (miniMaxConfigChanged) {
      this.lastMiniMaxConfigHash = currentMiniMaxConfigHash
      this.minimaxFetchGeneration += 1
    }
    const miniMaxGeneration = this.minimaxFetchGeneration
    const zcodePlanApiKey = zcodePlanConfigResult.config.apiKey
    // Hash credentials because only changes matter, never retain the raw key here.
    const currentZcodeConfigHash = zcodePlanApiKey
      ? `${zcodePlanConfigResult.config.site}|${createHash('sha256').update(zcodePlanApiKey).digest('hex')}`
      : (zcodePlanConfigResult.error ?? '')
    const zcodeConfigChanged = currentZcodeConfigHash !== this.lastZcodeConfigHash
    if (zcodeConfigChanged) {
      this.lastZcodeConfigHash = currentZcodeConfigHash
      this.zcodeFetchGeneration += 1
    }
    const zcodeGeneration = this.zcodeFetchGeneration
    const zcodePlanCredential = zcodePlanApiKey
      ? {
          apiKey: zcodePlanApiKey,
          baseUrl: ZCODE_PLAN_SITE_BASE_URLS[zcodePlanConfigResult.config.site]
        }
      : null
    this.updateState({
      ...previousState,
      claude: this.claudeStateAtCycleStart(previousState.claude),
      // A gated slot makes no attempt and cannot settle a fetching chip.
      codex: codexFetchGated
        ? codexStateBeforeFetch
        : this.withFetchingStatus(previousState.codex, 'codex'),
      opencodeGo: opencodeConfigChanged
        ? this.withFetchingStatus(null, 'opencode-go')
        : this.withFetchingStatus(previousState.opencodeGo, 'opencode-go'),
      kimi: this.withFetchingStatus(previousState.kimi, 'kimi'),
      antigravity: antigravityFetchAllowed
        ? this.withFetchingStatus(previousState.antigravity, 'antigravity')
        : (previousState.antigravity ?? antigravityUsageDisabledSnapshot()),
      minimax: miniMaxConfigChanged
        ? this.withFetchingStatus(null, 'minimax')
        : this.withFetchingStatus(previousState.minimax, 'minimax'),
      grok: this.withFetchingStatus(previousState.grok, 'grok'),
      cursor: this.withFetchingStatus(previousState.cursor, 'cursor'),
      zcode: zcodeConfigChanged
        ? this.withFetchingStatus(null, 'zcode')
        : this.withFetchingStatus(previousState.zcode, 'zcode')
    })
    const cursorResultPromise = Promise.all([
      import('../providers/cursor/cursor-auth'),
      import('../providers/cursor/cursor-fetcher')
    ])
      .then(async ([{ readCursorAuthSession }, { fetchCursorRateLimits }]) => {
        const authReadResult = await readCursorAuthSession({
          retryLinuxKeyringError: options?.force === true
        })
        this.cursorAuthConfigured = authReadResult.status === 'ok'
        return fetchCursorRateLimits({ signal, authReadResult })
      })
      .then(
        (value) => ({ status: 'fulfilled', value }) as const,
        (reason) => ({ status: 'rejected', reason }) as const
      )
    const zcodeResultPromise = (
      zcodePlanConfigResult.error
        ? Promise.resolve(this.getZcodePlanCredentialError(zcodePlanConfigResult.error))
        : import('../providers/zcode/zcode-usage-fetcher').then(({ fetchZcodeRateLimits }) =>
            fetchZcodeRateLimits({ signal, planCredential: zcodePlanCredential })
          )
    ).then(
      (value) => ({ status: 'fulfilled', value }) as const,
      (reason) => ({ status: 'rejected', reason }) as const
    )
    const antigravityResultPromise =
      antigravityFetchPromise ??
      Promise.resolve({
        status: 'fulfilled',
        value: previousState.antigravity ?? antigravityUsageDisabledSnapshot()
      } as const)
    const missingWslCodexHome =
      codexFetchGated || codexHomePath ? null : this.getMissingWslCodexHomeResult(codexTarget)
    const grokResultPromise = import('../providers/grok/grok-fetcher')
      .then(({ fetchGrokRateLimits }) =>
        fetchGrokRateLimits({
          signal,
          authReadResult: grokAuthReadResult
        })
      )
      .then(
        (value) => ({ status: 'fulfilled', value }) as const,
        (reason) => ({ status: 'rejected', reason }) as const
      )
    // Live display does not waive automated Retry-After gates.
    const claudeFetchGated =
      !this.isClaudeOAuthUsageEnabled() ||
      claudeGeneration !== this.claudeFetchGeneration ||
      (!options?.force && this.shouldSkipAutomatedFetch('claude', previousState.claude))
    // A Retry-After hold can expire during preparation, so pace the read from here.
    if (
      !claudeFetchGated &&
      !options?.force &&
      previousState.claude?.usageMetadata?.retryAtMs !== undefined
    ) {
      this.lastActiveFailureRetryAtByProvider.claude = Date.now()
    }
    const [claudeResult, codexResult, opencodeGoResult, kimiResult, miniMaxResult] =
      await Promise.allSettled([
        claudeFetchGated
          ? Promise.resolve(previousState.claude as ProviderRateLimits)
          : import('../providers/claude/claude-active-usage-fetch').then(
              ({ fetchActiveClaudeRateLimits }) =>
                fetchActiveClaudeRateLimits({
                  authPreparation: claudeAuthPreparation,
                  allowPtyFallback: this.shouldAllowClaudePtyFallback(claudeAuthPreparation),
                  allowUsagePanelSupplement: this.shouldAllowClaudeUsagePanelSupplement(),
                  networkProxySettings: this.networkProxySettingsResolver?.(),
                  signal: this.claudeUsageFetchSignal(signal)
                })
            ),
        codexFetchGated
          ? Promise.resolve(previousState.codex as ProviderRateLimits)
          : (missingWslCodexHome ??
            import('../providers/codex/codex-fetcher').then(({ fetchCodexRateLimits }) =>
              fetchCodexRateLimits({
                codexHomePath,
                readingAccount: codexHome.readingAccount,
                networkProxySettings: this.networkProxySettingsResolver?.(),
                signal
              })
            )),
        import('../providers/opencode-go/opencode-go-usage-source-selection').then(
          ({ fetchOpenCodeGoUsage }) =>
            fetchOpenCodeGoUsage({
              settingsApiKey: openCodeGoApiKey,
              // Store/env keys become known only when the fetch resolves them.
              onApiKeyResolved: (resolution) => {
                // A credential change invalidates stale in-flight presence results.
                if (opencodeGeneration !== this.opencodeFetchGeneration) {
                  return
                }
                // An undecryptable or briefly unreadable saved key still counts, so the bar stays up.
                this.openCodeGoApiKeyConfigured =
                  resolution.status === 'found' ||
                  openCodeGoApiKeyError !== null ||
                  openCodeGoApiKeyReadSkipped
              },
              cookie,
              force: options?.force,
              workspaceIdOverride: workspaceIdOverride || undefined,
              networkProxySettings: this.networkProxySettingsResolver?.(),
              signal
            })
        ),
        this.fetchKimiWithResolvedHome(),
        miniMaxConfigResult.error
          ? Promise.resolve(this.getMiniMaxCredentialError(miniMaxConfigResult.error))
          : import('../providers/minimax/minimax-fetcher').then(({ fetchMiniMaxRateLimits }) =>
              fetchMiniMaxRateLimits({
                cookie: miniMaxCookie,
                groupId: miniMaxGroupId,
                models: miniMaxModels,
                endpointMode: miniMaxEndpoint,
                apiKey: miniMaxApiKey
              })
            )
      ])
    if (signal.aborted) {
      return null
    }
    // Decryption diagnosis fills only an otherwise undiagnosed empty result; preserve actual cookie failures.
    if (
      openCodeGoApiKeyError &&
      opencodeGoResult.status === 'fulfilled' &&
      opencodeGoResult.value.status === 'unavailable'
    ) {
      opencodeGoResult.value = {
        ...opencodeGoResult.value,
        error: openCodeGoApiKeyError,
        status: 'error'
      }
    }
    return {
      claudeTarget,
      claudeGeneration,
      claudeAuthPreparation,
      claudeProvenance,
      codexTarget,
      previousState,
      codexFetchGated,
      codexStateBeforeFetch,
      codexProvenance,
      codexHomePath,
      codexGeneration,
      opencodeConfigChanged,
      opencodeGeneration,
      miniMaxConfigChanged,
      miniMaxGeneration,
      zcodeConfigChanged,
      zcodeGeneration,
      antigravityGeneration,
      claudeFetchGated,
      results: [claudeResult, codexResult, opencodeGoResult, kimiResult, miniMaxResult],
      grokResultPromise,
      cursorResultPromise,
      zcodeResultPromise,
      antigravityResultPromise
    }
  }
}
