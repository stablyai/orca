import { RateLimitServiceResultPolicy } from './service-result-policy'
import { withUsageReadingAccount } from '../providers/usage-reading-account'
import { isSystemDefaultClaudeAuth } from './service-types'
import { CursorUsage } from './sibling-providers/cursor-usage'
import { DeepSeekUsage } from './sibling-providers/deepseek-usage'
import { GrokUsage } from './sibling-providers/grok-usage'
import { KimiUsage } from './sibling-providers/kimi-usage'
import { MiniMaxUsage } from './sibling-providers/minimax-usage'
import { OpenCodeGoUsage } from './sibling-providers/opencode-go-usage'
import type { SiblingProviderHost } from './sibling-providers/sibling-provider-host'
import { ZcodeUsage } from './sibling-providers/zcode-usage'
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
import { errorMessage } from '../../../shared/errors/error-message'
import type { CredentialWatchedProvider } from './credential-change-fingerprint'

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
  private readonly siblingProviderHost: SiblingProviderHost = {
    providerUsageGate: this.providerUsageGate,
    lastActiveFailureRetryAtByProvider: this.lastActiveFailureRetryAtByProvider,
    currentState: () => this.state,
    updateState: (next) => this.updateState(next),
    networkProxySettings: () => this.networkProxySettingsResolver?.(),
    isProviderUsageEnabled: (provider) => this.isProviderUsageEnabled(provider),
    providerUsageAbortSignal: (provider) => this.providerUsageGate.signal(provider),
    withFetchingStatus: (...args) => this.withFetchingStatus(...args),
    applyStalePolicy: (...args) => this.applyStalePolicy(...args),
    trackActiveFailureStreak: (...args) => this.trackActiveFailureStreak(...args),
    trackWatchedProviderSettlement: (...args) => this.trackWatchedProviderSettlement(...args),
    watchHostCredential: (...args) => this.watchHostCredential(...args)
  }
  protected readonly cursorUsage = new CursorUsage(this.siblingProviderHost)
  protected readonly deepSeekUsage = new DeepSeekUsage(this.siblingProviderHost)
  protected readonly grokUsage = new GrokUsage(
    this.siblingProviderHost,
    this.grokAuthConfiguredAtStart
  )
  protected readonly kimiUsage = new KimiUsage(this.siblingProviderHost)
  protected readonly miniMaxUsage = new MiniMaxUsage(this.siblingProviderHost)
  protected readonly openCodeGoUsage = new OpenCodeGoUsage(this.siblingProviderHost)
  protected readonly zcodeUsage = new ZcodeUsage(this.siblingProviderHost)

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
    outcome: CodexRateLimitResetOutcome,
    codexGeneration: number
  ): Promise<RateLimitState> {
    const redeemedAt = Date.now()
    const source = this.usageReadingAccounts.codex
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
          error: errorMessage(error),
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
      codexGeneration === this.codexFetchGeneration &&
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
      if (
        outcome === 'reset' &&
        source === this.usageReadingAccounts.codex &&
        target.runtime === 'host'
      ) {
        this.noteQuotaReset('codex', redeemedAt)
      }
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
}
