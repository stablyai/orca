import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../wsl/discovery/wsl-default-distro'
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
  AntigravityTargetUsageRead,
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RuntimeTargetUsageProvider,
  RuntimeTargetUsageRead
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  fetchAntigravityReadingForTarget,
  stampAttributedAntigravityReading
} from './antigravity-reading-fetch'
import { RateLimitServiceAccountRefresh } from './service-account-refresh'

// Why: a hung WSL probe must not pin the renderer's owner usage read forever.
const TARGET_USAGE_READ_TIMEOUT_MS = 30_000
// Covers WSL credential gate (8 s) + version probe (5 s) + agy /usage timeout (30 s).
const ANTIGRAVITY_TARGET_USAGE_READ_TIMEOUT_MS = 45_000

const PROVIDERS: readonly RuntimeTargetUsageProvider[] = ['claude', 'codex']

type ProviderRead = { reading: ProviderRateLimits | null; readingAccountId?: string | null }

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
      const { reading, readingAccountId } = reads[index]
      // Why: the resolver's own account wins; otherwise only an unchanged selection proves whose reading it is.
      const accountId =
        readingAccountId !== undefined
          ? readingAccountId
          : before[provider] === after[provider]
            ? after[provider]
            : undefined
      if (accountId !== undefined) {
        result[provider] = { accountId, reading }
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
    const providerSignal = this.providerUsageAbortSignal(provider)
    const isBlocked = (): boolean =>
      providerSignal.aborted || (!explicit && !this.isProviderUsageEnabled(provider))
    if (isBlocked()) {
      return { reading: null }
    }
    return provider === 'claude'
      ? this.readClaudeUsageForTarget(
          normalizeClaudeAccountSelectionTarget(target),
          signal,
          isBlocked
        )
      : this.readCodexUsageForTarget(
          normalizeCodexAccountSelectionTarget(target),
          signal,
          isBlocked
        )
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

  /** A WSL distro's Antigravity reading on its own lane; never switches this desktop's fetch target or publishes state. */
  async readAntigravityUsageForTarget(
    target: RateLimitRuntimeTarget,
    explicit = false
  ): Promise<AntigravityTargetUsageRead> {
    if (target.runtime === 'wsl' && process.platform !== 'win32') {
      return {
        reading: usageReadError('antigravity', new Error('WSL is not available on this device.')),
        accounts: []
      }
    }
    const providerSignal = this.providerUsageAbortSignal('antigravity')
    const isBlocked = (): boolean =>
      providerSignal.aborted || !this.isProviderUsageEnabled('antigravity')
    if (isBlocked()) {
      return { reading: null, accounts: [] }
    }
    const combinedSignal = AbortSignal.any([
      AbortSignal.timeout(ANTIGRAVITY_TARGET_USAGE_READ_TIMEOUT_MS),
      providerSignal
    ])
    // Reuse the desktop's own Antigravity lane when both resolve to the same WSL distro (including "Default distro").
    if (await this.isSameResolvedAntigravityWslDistro(target, combinedSignal)) {
      if (isBlocked()) {
        return { reading: null, accounts: [] }
      }
      if (this.isAntigravityFetching) {
        await raceDeadline(this.waitForAntigravityFetchIdle(), combinedSignal).catch(() => {})
      } else if (
        explicit ||
        (!this.shouldSkipAutomatedFetch('antigravity', this.state.antigravity) &&
          this.shouldRefreshAntigravityNow(Date.now()))
      ) {
        await raceDeadline(
          this.fetchAntigravityOnly({ force: explicit, allowDisabled: false }),
          combinedSignal
        ).catch(() => {})
      }
      return isBlocked()
        ? { reading: null, accounts: [] }
        : { reading: this.state.antigravity, accounts: this.antigravityAccounts }
    }
    const recorder = this.antigravityAccountUsageRecorder
    const beforeSnapshot = recorder
      ? await raceDeadline(recorder.readSnapshot(target), combinedSignal).catch(() => null)
      : null
    if (isBlocked()) {
      return { reading: null, accounts: [] }
    }
    const rawReading = await fetchAntigravityReadingForTarget({
      signal: combinedSignal,
      target,
      targetKey: localAccountRuntimeTargetKey(target),
      networkProxySettings: this.networkProxySettingsResolver?.(),
      isStillValid: () => !isBlocked()
    })
    if (!rawReading || isBlocked()) {
      return { reading: null, accounts: [] }
    }
    if (!recorder || !beforeSnapshot?.login) {
      return { reading: rawReading, accounts: beforeSnapshot?.accounts ?? [] }
    }
    const finish = await raceDeadline(
      recorder.finish(target, beforeSnapshot.login, rawReading),
      combinedSignal
    ).catch(() => null)
    if (isBlocked()) {
      return { reading: null, accounts: [] }
    }
    // Never pair an unverified reading with pre-fetch accounts; a concurrent switch may have changed logins.
    if (!finish) {
      return { reading: null, accounts: [], switched: true }
    }
    if (finish.switched) {
      return { reading: null, accounts: finish.accounts, switched: true }
    }
    return {
      reading: finish.account
        ? stampAttributedAntigravityReading(rawReading, target, finish.account)
        : rawReading,
      accounts: finish.accounts
    }
  }

  private async isSameResolvedAntigravityWslDistro(
    target: RateLimitRuntimeTarget,
    signal: AbortSignal
  ): Promise<boolean> {
    if (target.runtime !== 'wsl' || this.antigravityFetchTarget.runtime !== 'wsl') {
      return false
    }
    const resolveDistro = async (name: string | null): Promise<string | null> => {
      const trimmed = name?.trim()
      if (trimmed) {
        return trimmed.toLowerCase()
      }
      const resolved = await raceDeadline(resolveWslDefaultDistro(), signal).catch(() => null)
      return resolved && resolved !== UNRESOLVED_WSL_DEFAULT ? resolved.trim().toLowerCase() : null
    }
    const [targetDistro, liveDistro] = await Promise.all([
      resolveDistro(target.wslDistro),
      resolveDistro(this.antigravityFetchTarget.wslDistro)
    ])
    return targetDistro !== null && targetDistro === liveDistro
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

function usageReadError(
  provider: 'claude' | 'codex' | 'antigravity',
  error: unknown
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: toErrorMessage(error),
    status: 'error'
  }
}
