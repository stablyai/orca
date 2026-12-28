import { allowsClaudePtyFallback, allowsClaudeUsagePanelSupplement } from './claude-usage-account'
import { missingWslCodexHomeReading } from './codex-usage-account'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import {
  normalizeClaudeAccountSelectionTarget,
  type NormalizedClaudeAccountSelectionTarget
} from '../../claude-accounts/selection/runtime-selection'
import {
  normalizeCodexAccountSelectionTarget,
  type NormalizedCodexAccountSelectionTarget
} from '#shared/agent-accounts/codex/codex-selection-lane'
import type {
  HeldTargetUsageLogins,
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RuntimeTargetUsageProvider,
  RuntimeTargetUsageRead,
  SystemDefaultUsageProvider,
  TargetUsageReadProvider,
  UsageReadingAccount
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { isSystemDefaultUsageProvider } from '#shared/agent-usage/rate-limits/system-default-usage-provider'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import { raceDeadline } from './antigravity-target-usage-read'
import { usageReadError } from './target-usage-read-error'
import {
  readCodexUsageLogin,
  readWslClaudeUsageLogin,
  type TargetUsageLogin
} from './target-usage-login'

// Why: a hung WSL probe must not pin the renderer's owner usage read forever.
const TARGET_USAGE_READ_TIMEOUT_MS = 30_000

const PROVIDERS: readonly TargetUsageReadProvider[] = ['claude', 'codex', 'copilot', 'grok']

type ProviderRead = {
  reading: ProviderRateLimits | null
  readingAccountId?: string | null
  login?: TargetUsageLogin
  heldLoginChanged?: boolean
  probeFailed?: true
}

type TargetUsageHost = {
  providerUsageAbortSignal: (provider: TargetUsageReadProvider) => AbortSignal
  isProviderUsageEnabled: (provider: TargetUsageReadProvider) => boolean
  isClaudeOAuthUsageEnabled: () => boolean
  networkProxySettings: () => ClaudeUsageProxySettings | undefined
  prepareClaudeAuth: (
    target: NormalizedClaudeAccountSelectionTarget
  ) => Promise<ClaudeRuntimeAuthPreparation> | undefined
  resolveCodexHome: (target: NormalizedCodexAccountSelectionTarget) => Promise<{
    skip: boolean
    homePath: string | null
    readingAccount?: UsageReadingAccount
  }>
}

/** Reads another runtime's selected accounts without touching the desktop's own usage state. */
export class RuntimeTargetUsageReader {
  constructor(private readonly host: TargetUsageHost) {}

  async read(
    target: RateLimitRuntimeTarget,
    providers: readonly TargetUsageReadProvider[],
    readSelection: () => Record<RuntimeTargetUsageProvider, string | null>,
    explicit = false,
    heldLogins?: HeldTargetUsageLogins
  ): Promise<RuntimeTargetUsageRead> {
    // Why: the list arrives over IPC, so only known providers are read.
    const wanted = PROVIDERS.filter((p) => Array.isArray(providers) && providers.includes(p))
    const before = readSelection()
    const automaticUsageOff = wanted.map((provider) => !this.host.isProviderUsageEnabled(provider))
    const signal = AbortSignal.timeout(TARGET_USAGE_READ_TIMEOUT_MS)
    const readOne = (provider: TargetUsageReadProvider, index: number): Promise<ProviderRead> =>
      this.readProviderForTarget(provider, target, signal, {
        explicit,
        recordLogin: explicit && automaticUsageOff[index] && target.runtime === 'wsl',
        heldLogin: isSystemDefaultUsageProvider(provider) ? undefined : heldLogins?.[provider]
      }).catch((error): ProviderRead => ({
        reading: usageReadError(provider, error)
      }))
    // Each provider fails alone: one resolver's rejection must not discard the other's reading.
    const reads = await Promise.all(wanted.map(readOne))
    const after = readSelection()
    const result: RuntimeTargetUsageRead = {}
    wanted.forEach((provider, index) => {
      const { reading, readingAccountId, login, heldLoginChanged, probeFailed } = reads[index]
      // Why: the resolver's own account wins; otherwise only an unchanged selection proves whose reading it is.
      const accountId =
        readingAccountId !== undefined
          ? readingAccountId
          : isSystemDefaultUsageProvider(provider)
            ? null
            : before[provider] === after[provider]
              ? after[provider]
              : undefined
      if (accountId === undefined) {
        return
      }
      // Why re-check: OAuth usage may have been turned off while a sibling provider was still reading.
      if (provider === 'claude' && !this.host.isClaudeOAuthUsageEnabled()) {
        result.claude = { accountId, reading: null }
        return
      }
      result[provider] = {
        accountId,
        reading,
        ...(automaticUsageOff[index] ? { automaticUsageOff: true } : {}),
        ...(login ? { login } : {}),
        ...(heldLoginChanged ? { heldLoginChanged: true } : {}),
        ...(probeFailed ? { probeFailed: true } : {})
      }
    })
    return result
  }

  private async readProviderForTarget(
    provider: TargetUsageReadProvider,
    target: RateLimitRuntimeTarget,
    signal: AbortSignal,
    request: { explicit: boolean; recordLogin: boolean; heldLogin: string | null | undefined }
  ): Promise<ProviderRead> {
    const { explicit, recordLogin, heldLogin } = request
    // Why: off Windows there is no WSL route, and the resolvers would fall back to the host's account.
    if (target.runtime === 'wsl' && process.platform !== 'win32') {
      throw new Error('WSL is not available on this device.')
    }
    const providerSignal = this.host.providerUsageAbortSignal(provider)
    const isBlocked = (): boolean =>
      providerSignal.aborted || (!explicit && !this.host.isProviderUsageEnabled(provider))
    if (isBlocked()) {
      return !isSystemDefaultUsageProvider(provider) && heldLogin !== undefined && !explicit
        ? {
            reading: null,
            ...(await this.checkHeldLogin(provider, target, signal, heldLogin))
          }
        : { reading: null }
    }
    if (isSystemDefaultUsageProvider(provider)) {
      return this.readSystemDefaultUsageForTarget(provider, target, signal, isBlocked)
    }
    return provider === 'claude'
      ? this.readClaudeUsageForTarget(
          normalizeClaudeAccountSelectionTarget(target),
          signal,
          isBlocked,
          explicit,
          recordLogin
        )
      : this.readCodexUsageForTarget(
          normalizeCodexAccountSelectionTarget(target),
          signal,
          isBlocked,
          recordLogin
        )
  }

  private async readSystemDefaultUsageForTarget(
    provider: SystemDefaultUsageProvider,
    target: RateLimitRuntimeTarget,
    signal: AbortSignal,
    isBlocked: () => boolean
  ): Promise<ProviderRead> {
    const providerSignal = this.host.providerUsageAbortSignal(provider)
    const combinedSignal = AbortSignal.any([signal, providerSignal])
    const copilotModule =
      provider === 'copilot' ? await import('../providers/copilot/copilot-wsl-usage') : null
    const readUsage = copilotModule
      ? copilotModule.readCopilotUsageForTarget
      : (await import('../providers/grok/grok-wsl-usage')).readGrokUsageForTarget
    if (isBlocked()) {
      return { reading: null, readingAccountId: null }
    }
    let reading: ProviderRateLimits | null
    try {
      // The deadline must cover the WSL running-state check as well as the distro read.
      reading = (await raceDeadline(readUsage(target, combinedSignal), combinedSignal)) ?? null
    } catch (error) {
      if (providerSignal.aborted || isBlocked()) {
        return { reading: null, readingAccountId: null }
      }
      // Why probeFailed: a failed or timed-out Copilot distro probe cannot tell whether the distro
      // is signed in, so the renderer suppresses false chips when desktop Copilot is unconfigured
      // while retaining failure state and backoff when desktop Copilot is configured.
      if (
        copilotModule &&
        (signal.aborted || error instanceof copilotModule.CopilotWslProbeError)
      ) {
        return { reading: null, readingAccountId: null, probeFailed: true }
      }
      // Why: a Grok read past its deadline may not know yet whether the distro is signed in.
      if (provider === 'grok' && signal.aborted) {
        return { reading: null, readingAccountId: null }
      }
      throw error
    }
    if (isBlocked()) {
      return { reading: null, readingAccountId: null }
    }
    if (copilotModule && signal.aborted) {
      return { reading: null, readingAccountId: null, probeFailed: true }
    }
    // Why null: Orca manages no accounts for these, so the reading is the target's System default.
    return { reading, readingAccountId: null }
  }

  /** Checks files only; an unreadable login (a stopped distro) is no evidence of a change. */
  private async checkHeldLogin(
    provider: RuntimeTargetUsageProvider,
    target: RateLimitRuntimeTarget,
    signal: AbortSignal,
    heldLogin: string | null
  ): Promise<Pick<ProviderRead, 'login' | 'heldLoginChanged'>> {
    if (provider === 'claude' && !this.host.isClaudeOAuthUsageEnabled()) {
      return {}
    }
    const combinedSignal = AbortSignal.any([signal, this.host.providerUsageAbortSignal(provider)])
    let current: TargetUsageLogin
    try {
      if (provider === 'claude') {
        const auth = this.host.prepareClaudeAuth(normalizeClaudeAccountSelectionTarget(target))
        current = await readWslClaudeUsageLogin(
          await raceDeadline(auth, combinedSignal),
          combinedSignal
        )
      } else {
        const resolving = this.host.resolveCodexHome(normalizeCodexAccountSelectionTarget(target))
        const home = await raceDeadline(resolving, combinedSignal)
        current = await readCodexUsageLogin(home?.homePath ?? null, combinedSignal)
      }
    } catch {
      return {}
    }
    if (current === undefined) {
      return {}
    }
    // Why null counts as a change: a kept reading needed a login, even one that could not be read.
    return heldLogin === null && current !== null
      ? { login: current }
      : { heldLoginChanged: current === null || current !== heldLogin }
  }

  private async readClaudeUsageForTarget(
    target: NormalizedClaudeAccountSelectionTarget,
    signal: AbortSignal,
    isBlocked: () => boolean,
    explicit: boolean,
    recordLogin: boolean
  ): Promise<ProviderRead> {
    // Why null: live statusline data belongs to the desktop's own fetch target, not this read's.
    if (!this.host.isClaudeOAuthUsageEnabled()) {
      return { reading: null }
    }
    const providerSignal = this.host.providerUsageAbortSignal('claude')
    const combinedSignal = AbortSignal.any([signal, providerSignal])
    const loaded = await Promise.all([
      raceDeadline(this.host.prepareClaudeAuth(target), combinedSignal),
      import('../providers/claude/claude-active-usage-fetch')
    ]).catch((error: unknown) => (providerSignal.aborted ? null : Promise.reject(error)))
    if (!loaded || isBlocked() || !this.host.isClaudeOAuthUsageEnabled()) {
      return { reading: null }
    }
    const [preparation, { fetchActiveClaudeRateLimits }] = loaded
    // Why before the fetch: a sign-in during it must read as a change, never adopt the old reading.
    const login = recordLogin
      ? await readWslClaudeUsageLogin(preparation, combinedSignal)
      : undefined
    if (isBlocked() || !this.host.isClaudeOAuthUsageEnabled()) {
      return { reading: null }
    }
    const reading = await fetchActiveClaudeRateLimits({
      authPreparation: preparation,
      allowPtyFallback: allowsClaudePtyFallback(preparation),
      allowUsagePanelSupplement: allowsClaudeUsagePanelSupplement(),
      networkProxySettings: this.host.networkProxySettings(),
      explicit,
      signal: combinedSignal
    })
    if (isBlocked() || !this.host.isClaudeOAuthUsageEnabled()) {
      return { reading: null }
    }
    return { reading, readingAccountId: preparation?.readingAccount?.accountId, login }
  }

  private async readCodexUsageForTarget(
    target: NormalizedCodexAccountSelectionTarget,
    signal: AbortSignal,
    isBlocked: () => boolean,
    recordLogin: boolean
  ): Promise<ProviderRead> {
    const providerSignal = this.host.providerUsageAbortSignal('codex')
    const combinedSignal = AbortSignal.any([signal, providerSignal])
    // The deadline must cover the WSL probes, not just the fetch: raceDeadline rejects a hung one.
    let home: Awaited<ReturnType<TargetUsageHost['resolveCodexHome']>> | undefined
    try {
      home = await raceDeadline(this.host.resolveCodexHome(target), combinedSignal)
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
    const missingWslHome = home.homePath ? null : missingWslCodexHomeReading(target)
    if (missingWslHome) {
      return { reading: missingWslHome, readingAccountId }
    }
    const { fetchCodexRateLimits } = await import('../providers/codex/codex-fetcher')
    const login = recordLogin ? await readCodexUsageLogin(home.homePath, combinedSignal) : undefined
    if (isBlocked()) {
      return { reading: null }
    }
    const reading = await fetchCodexRateLimits({
      codexHomePath: home.homePath,
      readingAccount: home.readingAccount,
      networkProxySettings: this.host.networkProxySettings(),
      signal: combinedSignal
    })
    if (isBlocked()) {
      return { reading: null }
    }
    return { reading, readingAccountId, login }
  }
}
