import { toErrorMessage } from './service-types'
import {
  normalizeCodexAccountSelectionTarget,
  type NormalizedCodexAccountSelectionTarget
} from '../../../shared/agent-accounts/codex/codex-selection-lane'
import {
  normalizeClaudeAccountSelectionTarget,
  type NormalizedClaudeAccountSelectionTarget
} from '../../claude-accounts/selection/runtime-selection'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RuntimeTargetUsageProvider,
  RuntimeTargetUsageRead
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { RateLimitServiceAccountRefresh } from './service-account-refresh'

// Why: a hung WSL probe must not pin the renderer's owner usage read forever.
const TARGET_USAGE_READ_TIMEOUT_MS = 30_000

const PROVIDERS: readonly RuntimeTargetUsageProvider[] = ['claude', 'codex']

type ProviderRead = {
  reading: ProviderRateLimits | null
  readingAccountId?: string | null
  skippedByPolicy?: true
}

export abstract class RateLimitServiceTargetUsageRead extends RateLimitServiceAccountRefresh {
  /** A WSL distro's selected-account readings; never switches this desktop's fetch target or publishes state (#42644). */
  async readUsageForRuntimeTarget(
    target: RateLimitRuntimeTarget,
    providers: readonly RuntimeTargetUsageProvider[],
    readSelection: () => Record<RuntimeTargetUsageProvider, string | null>,
    explicit = false
  ): Promise<RuntimeTargetUsageRead> {
    // Why: the list arrives over IPC, so only known providers are read.
    const wanted = PROVIDERS.filter((p) => Array.isArray(providers) && providers.includes(p))
    const before = readSelection()
    const signal = AbortSignal.timeout(TARGET_USAGE_READ_TIMEOUT_MS)
    const readOne = (provider: RuntimeTargetUsageProvider): Promise<ProviderRead> =>
      this.readProviderForTarget(provider, target, signal, explicit).catch(
        (error): ProviderRead => ({
          reading: usageReadError(provider, error)
        })
      )
    // Each provider fails alone: one resolver's rejection must not discard the other's reading.
    const reads = await Promise.all(wanted.map(readOne))
    const after = readSelection()
    const result: RuntimeTargetUsageRead = {}
    wanted.forEach((provider, index) => {
      const { reading, readingAccountId, skippedByPolicy } = reads[index]
      // Why: the resolver's own account wins; otherwise only an unchanged selection proves whose reading it is.
      const accountId =
        readingAccountId !== undefined
          ? readingAccountId
          : before[provider] === after[provider]
            ? after[provider]
            : undefined
      if (accountId !== undefined) {
        result[provider] = {
          accountId,
          reading,
          ...(target.runtime === 'wsl' && skippedByPolicy ? { skippedByPolicy } : {})
        }
      }
    })
    return result
  }

  private async readProviderForTarget(
    provider: RuntimeTargetUsageProvider,
    target: RateLimitRuntimeTarget,
    signal: AbortSignal,
    explicit: boolean
  ): Promise<ProviderRead> {
    // Why: off Windows there is no WSL route, and the resolvers would fall back to the host's account.
    if (target.runtime === 'wsl' && process.platform !== 'win32') {
      throw new Error('WSL is not available on this device.')
    }
    const oauthConsent = (): boolean => provider !== 'claude' || this.isClaudeOAuthUsageEnabled()
    if (!oauthConsent()) {
      return { reading: null }
    }
    const providerSignal = this.providerUsageAbortSignal(provider)
    if (!explicit && !this.isProviderUsageEnabled(provider)) {
      return { reading: null, skippedByPolicy: true }
    }
    const isBlocked = (): boolean =>
      providerSignal.aborted || (!explicit && !this.isProviderUsageEnabled(provider))
    const reading = await (provider === 'claude'
      ? this.readClaudeUsageForTarget(
          normalizeClaudeAccountSelectionTarget(target),
          signal,
          isBlocked
        )
      : this.readCodexUsageForTarget(
          normalizeCodexAccountSelectionTarget(target),
          signal,
          isBlocked
        ))
    return !explicit && isBlocked() && oauthConsent()
      ? { reading: null, skippedByPolicy: true }
      : reading
  }

  private async readClaudeUsageForTarget(
    target: NormalizedClaudeAccountSelectionTarget,
    signal: AbortSignal,
    isBlocked: () => boolean
  ): Promise<ProviderRead> {
    // Why null: live statusline data belongs to the desktop's own fetch target, not this read's.
    if (!this.isClaudeOAuthUsageEnabled()) {
      return { reading: null }
    }
    const providerSignal = this.providerUsageAbortSignal('claude')
    const combinedSignal = AbortSignal.any([signal, providerSignal])
    const loaded = await Promise.all([
      raceDeadline(this.claudeAuthPreparationResolver?.(target), combinedSignal),
      import('../providers/claude/claude-active-usage-fetch')
    ]).catch((error: unknown) => {
      if (providerSignal.aborted) {
        return null
      }
      throw error
    })
    if (!loaded || isBlocked() || !this.isClaudeOAuthUsageEnabled()) {
      return { reading: null }
    }
    const [preparation, { fetchActiveClaudeRateLimits }] = loaded
    const reading = await fetchActiveClaudeRateLimits({
      authPreparation: preparation,
      allowPtyFallback: this.shouldAllowClaudePtyFallback(preparation),
      allowUsagePanelSupplement: this.shouldAllowClaudeUsagePanelSupplement(),
      networkProxySettings: this.networkProxySettingsResolver?.(),
      signal: combinedSignal
    })
    if (isBlocked() || !this.isClaudeOAuthUsageEnabled()) {
      return { reading: null }
    }
    return { reading, readingAccountId: preparation?.readingAccount?.accountId }
  }

  private async readCodexUsageForTarget(
    target: NormalizedCodexAccountSelectionTarget,
    signal: AbortSignal,
    isBlocked: () => boolean
  ): Promise<ProviderRead> {
    const providerSignal = this.providerUsageAbortSignal('codex')
    const combinedSignal = AbortSignal.any([signal, providerSignal])
    // The deadline must cover the WSL probes, not just the fetch: raceDeadline rejects a hung one.
    let home: Awaited<ReturnType<typeof this.resolveCodexHome>> | undefined
    try {
      home = await raceDeadline(this.resolveCodexHome(target), combinedSignal)
    } catch (error) {
      if (providerSignal.aborted) {
        return { reading: null }
      }
      throw error
    }
    if (isBlocked()) {
      return { reading: null }
    }
    if (!home) {
      throw new Error('Codex home probe timed out')
    }
    // Why null: a stopped distro must not be booted by an owner usage read.
    if (home.skip) {
      return { reading: null }
    }
    const readingAccountId = home.readingAccount?.accountId
    const missingWslHome = home.homePath ? null : this.getMissingWslCodexHomeResult(target)
    if (missingWslHome) {
      return { reading: missingWslHome, readingAccountId }
    }
    const { fetchCodexRateLimits } = await import('../providers/codex/codex-fetcher')
    if (isBlocked()) {
      return { reading: null }
    }
    const reading = await fetchCodexRateLimits({
      codexHomePath: home.homePath,
      readingAccount: home.readingAccount,
      networkProxySettings: this.networkProxySettingsResolver?.(),
      signal: combinedSignal
    })
    if (isBlocked()) {
      return { reading: null }
    }
    return { reading, readingAccountId }
  }
}

/** Rejects at the signal's deadline; the abandoned probe cannot be cancelled, only ignored. */
function raceDeadline<T>(
  promise: Promise<T> | undefined,
  signal: AbortSignal
): Promise<T | undefined> {
  signal.throwIfAborted()
  const deadline = new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  return Promise.race([promise ?? Promise.resolve(undefined), deadline])
}

function usageReadError(provider: 'claude' | 'codex', error: unknown): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: toErrorMessage(error),
    status: 'error'
  }
}
