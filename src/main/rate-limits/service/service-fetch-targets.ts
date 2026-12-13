import { RateLimitServiceResultPolicy } from './service-result-policy'
import { withUsageReadingAccount } from '../providers/usage-reading-account'
import {
  isSystemDefaultClaudeAuth,
  type MiniMaxResolvedConfig,
  type ZcodePlanResolvedConfig,
  type DeepSeekResolvedConfig,
  type OpenCodeGoResolvedConfig,
  toErrorMessage
} from './service-types'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import type {
  CodexAccountSelectionTarget,
  NormalizedCodexAccountSelectionTarget
} from '../../../shared/agent-accounts/codex/codex-selection-lane'
import type { NormalizedClaudeAccountSelectionTarget } from '../../claude-accounts/selection/runtime-selection'
import type {
  ProviderRateLimits,
  RateLimitState,
  CodexRateLimitResetOutcome,
  UsageReadingAccount
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ApiKeyFileUnreadableError } from '../../credentials/api-key-file-unreadable-error'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type { CredentialWatchedProvider } from './credential-change-fingerprint'
import { getHostKimiHome } from '../../kimi/kimi-runtime-home'

const CODEX_RESET_REFRESH_RETRIES = 3
const CODEX_RESET_REFRESH_DELAY_MS = 250

function waitForCodexResetRefresh(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, CODEX_RESET_REFRESH_DELAY_MS))
}

function codexResetUsageVisible(
  fresh: ProviderRateLimits,
  previous: ProviderRateLimits | null
): boolean {
  if (fresh.status !== 'ok') {
    return false
  }
  if (!previous) {
    return (fresh.session?.usedPercent ?? 0) <= 0 && (fresh.weekly?.usedPercent ?? 0) <= 0
  }
  const sessionImproved =
    fresh.session !== null &&
    (previous.session === null || fresh.session.usedPercent < previous.session.usedPercent)
  const weeklyImproved =
    fresh.weekly !== null &&
    (previous.weekly === null || fresh.weekly.usedPercent < previous.weekly.usedPercent)
  return sessionImproved || weeklyImproved
}

export abstract class RateLimitServiceFetchTargets extends RateLimitServiceResultPolicy {
  protected async resolveCodexHome(target?: CodexAccountSelectionTarget): Promise<{
    skip: boolean
    homePath: string | null
    readingAccount?: UsageReadingAccount
  }> {
    const resolution = await this.codexHomePathResolver?.(target)
    if (!resolution) {
      return { skip: false, homePath: null }
    }
    return resolution.kind === 'skip'
      ? { skip: true, homePath: null }
      : {
          skip: false,
          homePath: resolution.codexHomePath,
          readingAccount: resolution.readingAccount
        }
  }

  protected watchHostCredential(
    provider: CredentialWatchedProvider,
    runtime: 'host' | 'wsl',
    homeOrConfigDir: string | null | undefined,
    signal?: AbortSignal
  ): Promise<void> {
    return this.credentialChangeWatcher.watchHost(provider, runtime, homeOrConfigDir, signal)
  }

  protected clearAccountObservationState(provider: 'claude' | 'codex'): void {
    this.usageReadingAccounts[provider] = undefined
    this.credentialChangeWatcher.clear(provider)
    if (provider === 'claude') {
      this.lastClaudeAuthSnapshot = null
      this.liveClaudeUsage = null
    }
  }

  protected trackWatchedProviderSettlement(
    provider: CredentialWatchedProvider,
    reading: ProviderRateLimits
  ): void {
    this.trackActiveFailureStreak(provider, reading)
    if (reading.status === 'ok') {
      this.credentialChangeWatcher.clear(provider)
    }
  }

  // WSL home resolution probes wsl.exe; chain it so other providers start immediately.
  protected async fetchKimiWithResolvedHome(signal?: AbortSignal): Promise<ProviderRateLimits> {
    if (signal?.aborted) {
      return providerDisabledUsageSnapshot('kimi')
    }
    const [home, { fetchKimiRateLimits }] = await Promise.all([
      this.kimiHomeResolver?.(),
      import('../providers/kimi/kimi-fetcher')
    ])
    if (signal?.aborted) {
      return providerDisabledUsageSnapshot('kimi')
    }
    const resolvedHome = home ?? {
      runtime: 'host' as const,
      wslDistro: null,
      path: getHostKimiHome()
    }
    await this.watchHostCredential('kimi', resolvedHome.runtime, resolvedHome.path, signal)
    if (signal?.aborted) {
      return providerDisabledUsageSnapshot('kimi')
    }
    return fetchKimiRateLimits({ home, signal })
  }

  // Watching the CLI's auth file lets a fresh `codebuddy` login recover usage without waiting a poll.
  protected async fetchCodebuddyWithCredentialWatch(
    signal?: AbortSignal
  ): Promise<ProviderRateLimits> {
    const { getCodebuddyAuthDir } = await import('../providers/codebuddy/codebuddy-credentials')
    await this.watchHostCredential('codebuddy', 'host', getCodebuddyAuthDir(), signal)
    const { fetchCodebuddyRateLimits } = await import('../providers/codebuddy/codebuddy-fetcher')
    return fetchCodebuddyRateLimits({ signal })
  }

  protected isSameCodexTarget(
    left: NormalizedCodexAccountSelectionTarget,
    right: NormalizedCodexAccountSelectionTarget
  ): boolean {
    return left.runtime === right.runtime && left.wslDistro === right.wslDistro
  }

  protected isSameClaudeTarget(
    left: NormalizedClaudeAccountSelectionTarget,
    right: NormalizedClaudeAccountSelectionTarget
  ): boolean {
    return left.runtime === right.runtime && left.wslDistro === right.wslDistro
  }

  protected getCodexProvenance(
    target: NormalizedCodexAccountSelectionTarget,
    codexHomePath: string | null
  ): string {
    const targetKey = target.runtime === 'wsl' ? `wsl:${target.wslDistro ?? '__default__'}` : 'host'
    return codexHomePath ? `${targetKey}:managed:${codexHomePath}` : `${targetKey}:system`
  }

  protected getMissingWslCodexHomeResult(
    target: NormalizedCodexAccountSelectionTarget
  ): ProviderRateLimits | null {
    if (target.runtime !== 'wsl') {
      return null
    }
    return {
      provider: 'codex',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: `WSL Codex home unavailable for ${target.wslDistro ?? 'default distro'}`,
      status: 'error'
    }
  }

  protected async fetchCodexResetResultState(
    target: NormalizedCodexAccountSelectionTarget,
    codexHomePath: string | null,
    stateBeforeReset: RateLimitState,
    outcome: CodexRateLimitResetOutcome
  ): Promise<RateLimitState> {
    let fresh: ProviderRateLimits = stateBeforeReset.codex ?? {
      provider: 'codex',
      session: null,
      weekly: null,
      updatedAt: 0,
      error: null,
      status: 'fetching'
    }
    for (
      let attempt = 0;
      attempt <= (outcome === 'reset' ? CODEX_RESET_REFRESH_RETRIES : 0);
      attempt += 1
    ) {
      if (attempt > 0) {
        await waitForCodexResetRefresh()
      }
      const controller = this.beginFetchCycle()
      try {
        const { fetchCodexRateLimits } = await import('../providers/codex/codex-fetcher')
        fresh = await fetchCodexRateLimits({
          codexHomePath,
          networkProxySettings: this.networkProxySettingsResolver?.(),
          signal: controller.signal
        })
      } catch (error) {
        fresh = {
          provider: 'codex',
          session: null,
          weekly: null,
          updatedAt: Date.now(),
          error: toErrorMessage(error),
          status: 'error'
        }
      } finally {
        this.finishFetchCycle(controller)
      }
      if (outcome !== 'reset' || codexResetUsageVisible(fresh, stateBeforeReset.codex)) {
        break
      }
    }

    const currentCodexHome = await this.resolveCodexHome(target)
    // Skips carry no provenance; never publish them as System Default usage.
    const stillActive =
      !currentCodexHome.skip &&
      this.isSameCodexTarget(this.codexFetchTarget, target) &&
      this.getCodexProvenance(target, currentCodexHome.homePath) ===
        this.getCodexProvenance(target, codexHomePath)
    // Still the redeemed home, so its account (if it is that account's own home) took this reading.
    const attributed = stillActive
      ? withUsageReadingAccount(fresh, currentCodexHome.readingAccount)
      : fresh
    const scopedCodex = this.applyStalePolicy(attributed, stateBeforeReset.codex)
    if (stillActive) {
      // Redemption is newer than prior reads; invalidate their generations before publishing.
      this.codexFetchGeneration += 1
      this.trackActiveFailureStreak('codex', fresh)
      this.updateState({
        ...this.state,
        codex: this.applyStalePolicy(attributed, this.state.codex)
      })
    }

    // Return the redeemed target even if global selection changed mid-request.
    return { ...stateBeforeReset, codex: scopedCodex, codexTarget: target }
  }

  protected shouldAllowClaudePtyFallback(
    authPreparation: ClaudeRuntimeAuthPreparation | undefined
  ): boolean {
    // Hidden Windows PTYs are less reliable; keep this supplement disabled.
    if (process.platform === 'win32') {
      return false
    }
    // System Default may read OAuth but must not launch Claude auth/browser flows.
    return !isSystemDefaultClaudeAuth(authPreparation)
  }

  protected shouldAllowClaudeUsagePanelSupplement(): boolean {
    return process.platform !== 'win32'
  }

  protected async resolveOpenCodeGoConfig(): Promise<OpenCodeGoResolvedConfig> {
    const config = this.openCodeGoConfigResolver?.() ?? {
      sessionCookie: '',
      workspaceIdOverride: ''
    }
    try {
      return {
        ...config,
        apiKey: (await this.openCodeGoApiKeyResolver?.()) ?? '',
        apiKeyError: null,
        apiKeyReadSkipped: false
      }
    } catch (error) {
      // Transient key-file failure supplies no verdict; skip this cycle without blaming credentials.
      if (error instanceof ApiKeyFileUnreadableError) {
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

  protected async resolveMiniMaxConfig(): Promise<MiniMaxResolvedConfig> {
    try {
      return {
        config: (await this.miniMaxConfigResolver?.()) ?? {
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
        error: toErrorMessage(error)
      }
    }
  }

  protected async resolveZcodePlanConfig(): Promise<ZcodePlanResolvedConfig> {
    try {
      return {
        config: (await this.zcodePlanConfigResolver?.()) ?? { site: 'zai', apiKey: '' },
        error: null
      }
    } catch (error) {
      // Key decryption failure affects ZCode only, not sibling refreshes.
      return { config: { site: 'zai', apiKey: '' }, error: toErrorMessage(error) }
    }
  }

  protected async resolveDeepSeekConfig(): Promise<DeepSeekResolvedConfig> {
    try {
      return {
        config: (await this.deepSeekConfigResolver?.()) ?? { apiKey: '', source: null },
        error: null
      }
    } catch (error) {
      return { config: { apiKey: '', source: null }, error: toErrorMessage(error) }
    }
  }
}
