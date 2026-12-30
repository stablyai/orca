import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '#shared/agent-accounts/host-system-default-usage'
import {
  EXTERNAL_USAGE_PROVIDERS,
  hasAnyExternalUsageSource,
  resolveEffectiveUsageSource,
  type EffectiveUsageSource,
  type ExternalUsageAccountLookupHint,
  type ExternalUsageCommandConfig,
  type ExternalUsageProvider,
  type ExternalUsageSourcesSettings,
  type ExternalUsageTestResult
} from '#shared/agent-usage/rate-limits/external-usage-source-types'
import type {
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
import { mergeClaudePassiveWithExternal } from '../providers/external/external-usage-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { ExternalAntigravityUsage } from './external-antigravity-usage'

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

type ExternalUsageAccountRuntime = { runtime: 'host' | 'wsl'; wslDistro: string | null }

export type ExternalClaudeReadRequest = {
  authPreparation: ClaudeRuntimeAuthPreparation | undefined
  target: RateLimitRuntimeTarget
  /** Read after the command settles, so a statusLine report from meanwhile is not overwritten. */
  liveUsage: () => ProviderRateLimits | null
  signal?: AbortSignal
  force?: boolean
}

export type ExternalCodexReadRequest = {
  target: RateLimitRuntimeTarget
  readingAccount: UsageReadingAccount | undefined
  provenance: string
  signal?: AbortSignal
  force?: boolean
}

type FullCycleOverrideParams = {
  claudeAuth: ClaudeRuntimeAuthPreparation | undefined
  claudeTarget: RateLimitRuntimeTarget
  claudeLiveUsage: () => ProviderRateLimits | null
  codexHome: { skip: boolean; homePath: string | null; readingAccount?: UsageReadingAccount }
  codexTarget: RateLimitRuntimeTarget
  codexProvenance: string | null
  missingWslCodexHome: ProviderRateLimits | null
  networkProxySettings: () => ClaudeUsageProxySettings | undefined
  force: boolean
}

type FullCycleOverrides = {
  fetchClaudeOverride?: (signal: AbortSignal) => Promise<ProviderRateLimits>
  fetchCodexOverride?: (signal: AbortSignal) => Promise<ProviderRateLimits>
}

/** Settings key for an account; the host System default's usage id stores its override as `system-default`. */
export function toExternalUsageAccountId(
  provider: ExternalUsageProvider,
  accountId: string | null
): string | null {
  return provider !== 'antigravity' && accountId === HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
    ? null
    : accountId
}

export function externalUsageProvenance(
  accountId: string | null,
  { runtime, wslDistro }: ExternalUsageAccountRuntime
): string {
  if (accountId === null) {
    return 'system'
  }
  return runtime === 'wsl' && wslDistro
    ? `profile:${accountId}:wsl:${wslDistro}`
    : `profile:${accountId}`
}

/** Coordinates user-configured external usage tools across Claude, Codex, and Antigravity. */
export class ExternalUsageService {
  private configResolver: (() => ExternalUsageSourcesSettings | undefined) | null = null
  private metadataResolver:
    | ((provider: ExternalUsageProvider, accountId: string | null) => ExternalUsageAccountMetadata)
    | null = null
  private runner: ExternalUsageRunner = DEFAULT_RUNNER
  private appliedProviderSettings = new Map<ExternalUsageProvider, string>()
  readonly antigravity = new ExternalAntigravityUsage({
    resolveSource: (accountId) => this.resolveFor('antigravity', accountId),
    accountOverrideIds: () => Object.keys(this.configResolver?.()?.antigravity?.accounts ?? {}),
    readEntries: (config, options) => this.runner.readAntigravityEntries(config, options)
  })

  setConfigResolver(resolver: () => ExternalUsageSourcesSettings | undefined): void {
    this.configResolver = resolver
    this.takeChangedProviders()
  }

  /** Providers whose saved setting changed since the last call, so only their readings are redone. */
  takeChangedProviders(): Set<ExternalUsageProvider> {
    const config = this.configResolver?.()
    const changed = new Set<ExternalUsageProvider>()
    for (const provider of EXTERNAL_USAGE_PROVIDERS) {
      const serialized = JSON.stringify(config?.[provider] ?? null)
      if (this.appliedProviderSettings.get(provider) !== serialized) {
        changed.add(provider)
        this.appliedProviderSettings.set(provider, serialized)
      }
    }
    return changed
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
    this.antigravity.clear()
  }

  resolveFor(provider: ExternalUsageProvider, accountId: string | null): EffectiveUsageSource {
    return resolveEffectiveUsageSource(
      this.configResolver?.(),
      provider,
      toExternalUsageAccountId(provider, accountId)
    )
  }

  isExternal(provider: ExternalUsageProvider, accountId: string | null): boolean {
    return this.resolveFor(provider, accountId).mode === 'external'
  }

  hasAnyExternal(provider: ExternalUsageProvider): boolean {
    return hasAnyExternalUsageSource(this.configResolver?.(), provider)
  }

  /** Never returns null: a failed or unmatched command publishes its cause unless live data covers it. */
  async readClaude(
    config: ExternalUsageCommandConfig,
    request: ExternalClaudeReadRequest
  ): Promise<ProviderRateLimits> {
    const { authPreparation, target } = request
    const accountId = authPreparation?.readingAccount?.accountId ?? null
    const runtime = {
      runtime: authPreparation?.runtime ?? target.runtime,
      wslDistro: authPreparation?.wslDistro ?? target.wslDistro ?? null
    }
    const external = await this.runner.readProviderUsage(
      config,
      'claude',
      this.lookupHint('claude', accountId, runtime),
      authPreparation?.provenance ?? 'system',
      { force: request.force, signal: request.signal }
    )
    return mergeClaudePassiveWithExternal(external, request.liveUsage(), Date.now())
  }

  readAccount(
    provider: 'claude' | 'codex',
    config: ExternalUsageCommandConfig,
    accountId: string,
    runtime: ExternalUsageAccountRuntime,
    options: { force: boolean; signal?: AbortSignal }
  ): Promise<ProviderRateLimits> {
    const usageAccountId = toExternalUsageAccountId(provider, accountId)
    return this.runner.readProviderUsage(
      config,
      provider,
      this.lookupHint(provider, usageAccountId, runtime),
      externalUsageProvenance(usageAccountId, runtime),
      options
    )
  }

  /** Not handled only when the command failed and the source allows the native fallback. */
  async readCodex(
    config: ExternalUsageCommandConfig,
    request: ExternalCodexReadRequest
  ): Promise<ExternalUsageReadOutcome> {
    const accountId = request.readingAccount?.accountId ?? null
    const runtime = {
      runtime: request.readingAccount?.runtime ?? request.target.runtime,
      wslDistro: request.readingAccount?.wslDistro ?? request.target.wslDistro ?? null
    }
    const reading = await this.runner.readProviderUsage(
      config,
      'codex',
      this.lookupHint('codex', accountId, runtime),
      request.provenance,
      { force: request.force, signal: request.signal }
    )
    return reading.status === 'ok' || !config.fallbackToNative
      ? { handled: true, reading }
      : { handled: false }
  }

  testCommand(
    provider: ExternalUsageProvider,
    config: ExternalUsageCommandConfig,
    hint?: ExternalUsageAccountLookupHint
  ): Promise<ExternalUsageTestResult> {
    return this.runner.testCommand(provider, config, hint)
  }

  /** Full-cycle fetchers for selected accounts whose source is external; native accounts get none. */
  cycleOverrides(params: FullCycleOverrideParams): FullCycleOverrides {
    return {
      fetchClaudeOverride: this.fullCycleClaudeOverride(params),
      fetchCodexOverride: this.fullCycleCodexOverride(params)
    }
  }

  private fullCycleClaudeOverride(
    params: FullCycleOverrideParams
  ): FullCycleOverrides['fetchClaudeOverride'] {
    const source = this.resolveFor('claude', params.claudeAuth?.readingAccount?.accountId ?? null)
    if (source.mode === 'native') {
      return undefined
    }
    return async (signal) => {
      const reading = await this.readClaude(source.external, {
        authPreparation: params.claudeAuth,
        target: params.claudeTarget,
        liveUsage: params.claudeLiveUsage,
        signal,
        force: params.force
      })
      // Mirrors the native fetcher: an aborted read must not publish a cancellation as usage.
      return signal.aborted ? providerDisabledUsageSnapshot('claude') : reading
    }
  }

  private fullCycleCodexOverride(
    params: FullCycleOverrideParams
  ): FullCycleOverrides['fetchCodexOverride'] {
    const { codexHome, codexProvenance } = params
    const source = this.resolveFor('codex', codexHome.readingAccount?.accountId ?? null)
    if (codexHome.skip || !codexProvenance || source.mode === 'native') {
      return undefined
    }
    return async (signal) => {
      const outcome = await this.readCodex(source.external, {
        target: params.codexTarget,
        readingAccount: codexHome.readingAccount,
        provenance: codexProvenance,
        signal,
        force: params.force
      })
      if (outcome.handled) {
        return outcome.reading
      }
      // Why here: the external command needs no Codex home, but the native fallback does.
      if (params.missingWslCodexHome) {
        return params.missingWslCodexHome
      }
      const { fetchCodexRateLimits } = await import('../providers/codex/codex-fetcher')
      return fetchCodexRateLimits({
        codexHomePath: codexHome.homePath,
        readingAccount: codexHome.readingAccount,
        networkProxySettings: params.networkProxySettings(),
        signal
      })
    }
  }

  private lookupHint(
    provider: 'claude' | 'codex',
    accountId: string | null,
    runtime: ExternalUsageAccountRuntime
  ): ExternalUsageAccountLookupHint {
    const usageAccountId = toExternalUsageAccountId(provider, accountId)
    return {
      accountId: usageAccountId,
      ...this.metadataResolver?.(provider, usageAccountId),
      runtime: runtime.runtime,
      wslDistro: runtime.wslDistro
    }
  }
}
