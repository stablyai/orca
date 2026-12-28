import {
  hasAnyExternalUsageSource,
  resolveEffectiveUsageSource,
  type ExternalUsageAccountLookupHint,
  type ExternalUsageCommandConfig,
  type ExternalUsageProvider,
  type ExternalUsageSourcesSettings,
  type ExternalUsageTestResult
} from '#shared/agent-usage/rate-limits/external-usage-source-types'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  UsageReadingAccount
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import {
  readExternalAntigravityEntries,
  readExternalProviderUsage,
  testExternalUsageCommand
} from '../providers/external/external-usage-runner'
import {
  matchExternalUsageEntry,
  mergeClaudePassiveWithExternal,
  mergeExternalAntigravityAccounts,
  toProviderRateLimitsFromExternal,
  type NormalizedExternalUsageEntry
} from '../providers/external/external-usage-types'

export type ExternalUsageAccountMetadata = Omit<
  ExternalUsageAccountLookupHint,
  'accountId' | 'runtime' | 'wslDistro'
>

export type ExternalUsageRunner = {
  readProviderUsage: typeof readExternalProviderUsage
  readAntigravityEntries: typeof readExternalAntigravityEntries
  testCommand: typeof testExternalUsageCommand
}

const DEFAULT_RUNNER: ExternalUsageRunner = {
  readProviderUsage: readExternalProviderUsage,
  readAntigravityEntries: readExternalAntigravityEntries,
  testCommand: testExternalUsageCommand
}

export type ExternalUsageReadOutcome =
  | { handled: true; reading: ProviderRateLimits }
  | { handled: false }

/** Coordinates user-configured external usage tools across Claude, Codex, and Antigravity. */
export class ExternalUsageService {
  private configResolver: (() => ExternalUsageSourcesSettings | undefined) | null = null
  private metadataResolver:
    | ((provider: ExternalUsageProvider, accountId: string | null) => ExternalUsageAccountMetadata)
    | null = null
  private runner: ExternalUsageRunner = DEFAULT_RUNNER
  private cachedAntigravityEntries: readonly NormalizedExternalUsageEntry[] = []

  setConfigResolver(resolver: () => ExternalUsageSourcesSettings | undefined): void {
    this.configResolver = resolver
  }

  setMetadataResolver(
    resolver: (
      provider: ExternalUsageProvider,
      accountId: string | null
    ) => ExternalUsageAccountMetadata
  ): void {
    this.metadataResolver = resolver
  }

  setRunnerForTests(runner: Partial<ExternalUsageRunner> | null): void {
    this.runner = runner ? { ...DEFAULT_RUNNER, ...runner } : DEFAULT_RUNNER
    if (!runner) {
      this.cachedAntigravityEntries = []
    }
  }

  resolveFor(
    provider: ExternalUsageProvider,
    accountId: string | null
  ): { mode: 'native' | 'external'; external?: ExternalUsageCommandConfig } {
    return resolveEffectiveUsageSource(this.configResolver?.(), provider, accountId)
  }

  isExternal(provider: ExternalUsageProvider, accountId: string | null): boolean {
    return this.resolveFor(provider, accountId).mode === 'external'
  }

  hasAnyExternal(provider: ExternalUsageProvider): boolean {
    return hasAnyExternalUsageSource(this.configResolver?.(), provider)
  }

  private getAntigravityConfig(): ExternalUsageCommandConfig | null {
    const providerLevel = this.resolveFor('antigravity', null)
    if (providerLevel.mode === 'external' && providerLevel.external) {
      return providerLevel.external
    }
    const accounts = this.configResolver?.()?.antigravity?.accounts ?? {}
    for (const id of Object.keys(accounts)) {
      const resolved = this.resolveFor('antigravity', id)
      if (resolved.mode === 'external' && resolved.external) {
        return resolved.external
      }
    }
    return null
  }

  async readClaude(
    authPreparation: ClaudeRuntimeAuthPreparation | undefined,
    target: RateLimitRuntimeTarget,
    fallback: ProviderRateLimits,
    liveUsage: ProviderRateLimits | null,
    signal: AbortSignal,
    force?: boolean
  ): Promise<ProviderRateLimits> {
    const accountId = authPreparation?.readingAccount?.accountId ?? null
    const resolved = this.resolveFor('claude', accountId)
    if (resolved.mode !== 'external' || !resolved.external) {
      return fallback
    }
    const meta = this.metadataResolver?.('claude', accountId)
    const hint: ExternalUsageAccountLookupHint = {
      accountId,
      ...meta,
      runtime: authPreparation?.runtime ?? target.runtime,
      wslDistro: authPreparation?.wslDistro ?? target.wslDistro
    }
    const external = await this.runner
      .readProviderUsage(
        resolved.external,
        'claude',
        hint,
        authPreparation?.provenance ?? 'system',
        { force, signal }
      )
      .catch(() => null)
    return mergeClaudePassiveWithExternal(external, liveUsage, Date.now(), fallback)
  }

  async readClaudeAccount(
    accountId: string,
    runtime: 'host' | 'wsl',
    wslDistro: string | null,
    provenance: string,
    force?: boolean
  ): Promise<ProviderRateLimits | null> {
    const resolved = this.resolveFor('claude', accountId)
    if (resolved.mode !== 'external' || !resolved.external) {
      return null
    }
    const meta = this.metadataResolver?.('claude', accountId)
    return this.runner
      .readProviderUsage(
        resolved.external,
        'claude',
        { accountId, ...meta, runtime, wslDistro },
        provenance,
        { force }
      )
      .catch(() => null)
  }

  async readCodex(
    target: RateLimitRuntimeTarget,
    readingAccount: UsageReadingAccount | undefined,
    provenance: string,
    signal: AbortSignal,
    force?: boolean
  ): Promise<ExternalUsageReadOutcome> {
    const accountId = readingAccount?.accountId ?? null
    const resolved = this.resolveFor('codex', accountId)
    if (resolved.mode !== 'external' || !resolved.external) {
      return { handled: false }
    }
    const meta = this.metadataResolver?.('codex', accountId)
    const hint: ExternalUsageAccountLookupHint = {
      accountId,
      ...meta,
      runtime: readingAccount?.runtime ?? target.runtime,
      wslDistro: readingAccount?.wslDistro ?? target.wslDistro
    }
    const reading = await this.runner
      .readProviderUsage(resolved.external, 'codex', hint, provenance, { force, signal })
      .catch(() => null)
    if (reading?.status === 'ok') {
      return { handled: true, reading }
    }
    if (resolved.external.fallbackToNative) {
      return { handled: false }
    }
    return {
      handled: true,
      reading: reading ?? {
        provider: 'codex',
        session: null,
        weekly: null,
        updatedAt: Date.now(),
        error: `External usage command did not return a reading for ${accountId ?? 'system default'}.`,
        status: 'error',
        usageMetadata: {
          source: 'cli',
          attemptedSources: ['cli'],
          failureKind: 'usage-unavailable',
          credentialSource: 'external-command',
          authProvenance: provenance
        }
      }
    }
  }

  async refreshAntigravityEntries(
    signal?: AbortSignal,
    force?: boolean
  ): Promise<readonly NormalizedExternalUsageEntry[] | null> {
    const config = this.getAntigravityConfig()
    if (!config) {
      return null
    }
    const entries = await this.runner
      .readAntigravityEntries(config, { force, signal })
      .catch(() => null)
    if (!entries) {
      return null
    }
    this.cachedAntigravityEntries = entries
    return entries
  }

  antigravityFallbackToNative(): boolean {
    return this.getAntigravityConfig()?.fallbackToNative === true
  }

  mergeAntigravityAccounts(
    accounts: readonly AntigravityAccountUsage[]
  ): AntigravityAccountUsage[] {
    if (!this.hasAnyExternal('antigravity') || this.cachedAntigravityEntries.length === 0) {
      return [...accounts]
    }
    return mergeExternalAntigravityAccounts(accounts, this.cachedAntigravityEntries)
  }

  matchActiveAntigravity(accounts: readonly AntigravityAccountUsage[]): ProviderRateLimits | null {
    const entries = this.cachedAntigravityEntries
    if (entries.length === 0) {
      return null
    }
    const active = accounts.find((a) => a.active)
    const config = this.getAntigravityConfig()
    const matched = matchExternalUsageEntry(
      entries,
      {
        accountId: active?.accountId ?? null,
        email: active?.email,
        displayName: active?.displayName
      },
      config?.accountSelector
    )
    return matched
      ? toProviderRateLimitsFromExternal(
          matched,
          { accountId: active?.accountId ?? null },
          'external'
        )
      : null
  }

  testCommand(
    provider: ExternalUsageProvider,
    config: ExternalUsageCommandConfig,
    hint?: ExternalUsageAccountLookupHint
  ): Promise<ExternalUsageTestResult> {
    return this.runner.testCommand(provider, config, hint)
  }

  cycleOverrides(params: {
    claudeAuth: ClaudeRuntimeAuthPreparation | undefined
    claudeTarget: RateLimitRuntimeTarget
    claudeFallback: () => ProviderRateLimits
    claudeLiveUsage: ProviderRateLimits | null
    codexHome: { skip: boolean; homePath: string | null; readingAccount?: UsageReadingAccount }
    codexTarget: RateLimitRuntimeTarget
    codexProvenance: string | null
    networkProxySettings: () => ClaudeUsageProxySettings | undefined
    force: boolean
  }): {
    fetchClaudeOverride?: (signal: AbortSignal) => Promise<ProviderRateLimits>
    fetchCodexOverride?: (signal: AbortSignal) => Promise<ProviderRateLimits>
  } {
    const claudeAccountId = params.claudeAuth?.readingAccount?.accountId ?? null
    const codexAccountId = params.codexHome.readingAccount?.accountId ?? null
    const codexProv = params.codexProvenance
    return {
      fetchClaudeOverride: this.isExternal('claude', claudeAccountId)
        ? (signal) =>
            this.readClaude(
              params.claudeAuth,
              params.claudeTarget,
              params.claudeFallback(),
              params.claudeLiveUsage,
              signal,
              params.force
            )
        : undefined,
      fetchCodexOverride:
        !params.codexHome.skip && codexProv && this.isExternal('codex', codexAccountId)
          ? async (signal) => {
              const out = await this.readCodex(
                params.codexTarget,
                params.codexHome.readingAccount,
                codexProv,
                signal,
                params.force
              )
              if (out.handled) {
                return out.reading
              }
              const { fetchCodexRateLimits } = await import('../providers/codex/codex-fetcher')
              return fetchCodexRateLimits({
                codexHomePath: params.codexHome.homePath,
                readingAccount: params.codexHome.readingAccount,
                networkProxySettings: params.networkProxySettings(),
                signal
              })
            }
          : undefined
    }
  }
}
