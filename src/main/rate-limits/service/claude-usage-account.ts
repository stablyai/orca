import type {
  ProviderRateLimits,
  UsageReadingAccount
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { hasNoClaudePlan } from '#shared/agent-usage/rate-limits/usage-sign-out'
import { readUserClaudeConfigDir } from '../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  onClaudeSavedLoginUseChanged,
  withoutEndlessClaudeWait
} from '../../claude-accounts/runtime-auth/claude-saved-login-use'
import type { ClaudeWindowsLoginLocation } from '../../claude-accounts/runtime-auth/claude-windows-credentials'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import type { NormalizedClaudeAccountSelectionTarget } from '../../claude-accounts/selection/runtime-selection'
import { resolveLoginShellEnvironment } from '../../shell-environment/login-shell-environment'
import { resolveClaudeOAuthCredentialReadOptions } from '../providers/claude/claude-oauth-credentials'
import {
  claudeOAuthUsageDisabledResult,
  isClaudeNonSubscriptionUsage
} from '../providers/claude/claude-usage-result'
import { resolveClaudeUsageHomeKey } from '../providers/claude/claude-usage-holds'
import type { ActiveReadings } from './active-readings'
import type { CredentialChangeWatcher } from './credential-change-fingerprint'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type { ProviderUsageGate } from './provider-usage-gate'
import {
  bindActiveClaudeOutcome,
  type InactiveClaudeCoordinatorState
} from './service-inactive-claude-coordination'
import { keepLiveClaudeOnMissingOAuthScope, mergeFetchAlongsideLive } from './service-live-merge'
import {
  applyStalePolicy,
  hasKnownProvenanceChange,
  withFetchingStatus,
  withoutResetWindows
} from './service-result-policy'
import {
  isSystemDefaultClaudeAuth,
  MIN_REFETCH_MS,
  normalizeClaudeConfigDir,
  type ClaudeAuthPreparationResolver,
  type ClaudeOAuthUsageEnabledResolver
} from './service-types'
import {
  isSameUsageTarget,
  nextReadingSource,
  type UsageReadingSource
} from './usage-reading-source'

export function allowsClaudePtyFallback(
  authPreparation: ClaudeRuntimeAuthPreparation | undefined
): boolean {
  // Hidden Windows PTYs are less reliable; keep this supplement disabled.
  if (process.platform === 'win32') {
    return false
  }
  // System Default may read OAuth but must not launch Claude auth/browser flows.
  return !isSystemDefaultClaudeAuth(authPreparation)
}

export function allowsClaudeUsagePanelSupplement(): boolean {
  return process.platform !== 'win32'
}

// A live receipt preserves display, not proof of selected-account freshness.
export function isLiveClaudeUsageFresh(limits: ProviderRateLimits | null): boolean {
  return Boolean(
    limits?.status === 'ok' &&
    limits.usageMetadata?.source === 'live-session' &&
    Date.now() - limits.updatedAt < MIN_REFETCH_MS
  )
}

type ClaudeLogin = {
  checkedAt?: number
  checkStartedAt?: number
  configDir: string | null
  home: string | undefined
  /** Where a refusal of this login's usage reads is held. */
  holdKey: string
  provenance: string
  readingAccount?: UsageReadingAccount
}

/** The selected Claude account: where it is read from, when it was last checked, and its live usage. */
export class ClaudeUsageAccount {
  target: NormalizedClaudeAccountSelectionTarget = { runtime: 'host', wslDistro: null }
  generation = 0
  authResolver: ClaudeAuthPreparationResolver | null = null
  oauthEnabledResolver: ClaudeOAuthUsageEnabledResolver | null = null
  readingSource: UsageReadingSource | undefined
  liveUsage: ProviderRateLimits | null = null
  // Why: cached display receipts cannot establish when the selected account was last checked.
  lastCheckedAt: number | null = null
  // Capture account attribution once per cycle instead of rerunning auth preparation on every post.
  login: ClaudeLogin | null = null
  private abortController = new AbortController()

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      credentialWatcher: CredentialChangeWatcher
      coord: InactiveClaudeCoordinatorState
    }
  ) {
    // Why now: a reading that waits for Claude is not polled again until its login changes.
    onClaudeSavedLoginUseChanged(() => {
      const shown = deps.readings.current.claude
      const settled = shown && withoutEndlessClaudeWait(shown)
      if (settled !== shown) {
        deps.readings.set('claude', settled)
      }
    })
  }

  /** Fires when the account is switched or its OAuth usage is turned off. */
  get signal(): AbortSignal {
    return this.abortController.signal
  }

  abortReads(): void {
    this.abortController.abort()
    this.abortController = new AbortController()
  }

  targetKey = (t = this.target) =>
    t.runtime === 'wsl' ? `wsl:${(t.wslDistro ?? '').toLowerCase()}` : 'host'
  queueScope = () => ({ k: this.targetKey(), g: this.generation })
  bindOutcome = (exp: boolean, t: typeof this.target, g: number) => {
    const k = this.targetKey(t)
    const ok = () => g === this.generation && k === this.targetKey()
    if (this.login && ok()) {
      this.login.checkStartedAt = Date.now()
    }
    return bindActiveClaudeOutcome(this.deps.coord, exp, ok)
  }

  recordCheck(reading: ProviderRateLimits | null): void {
    this.lastCheckedAt = reading?.updatedAt ?? null
    const login = this.login
    if (!reading) {
      delete login?.checkedAt
    } else if (login && reading.status === 'ok') {
      const start = Math.min(login.checkStartedAt ?? reading.updatedAt, reading.updatedAt)
      login.checkedAt = Math.max(login.checkedAt ?? 0, start)
    }
  }

  isOAuthEnabled(): boolean {
    return this.oauthEnabledResolver?.() ?? true
  }

  fetchSignal(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([signal, this.abortController.signal, this.deps.gate.signal('claude')])
  }

  /** A cycle that was already preparing when OAuth was turned off or its signal aborted must not read. */
  cycleFetchGated(signal: AbortSignal, gated: boolean): boolean {
    return gated || signal.aborted || !this.isOAuthEnabled()
  }

  usageWithoutOAuth(): ProviderRateLimits {
    const live = this.liveUsage ? withoutResetWindows(this.liveUsage, Date.now()) : null
    return live?.session || live?.weekly ? live : claudeOAuthUsageDisabledResult()
  }

  stateAtCycleStart(limits: ProviderRateLimits | null): ProviderRateLimits {
    if (!this.deps.gate.isEnabled('claude')) {
      return limits?.updatedAt ? limits : providerDisabledUsageSnapshot('claude')
    }
    return this.isOAuthEnabled() ? withFetchingStatus(limits, 'claude') : this.usageWithoutOAuth()
  }

  resolveFetched(
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ): ProviderRateLimits {
    if (!this.isOAuthEnabled()) {
      return this.usageWithoutOAuth()
    }
    this.recordCheck(fresh)
    // Failed OAuth must preserve newer live display while forwarding Retry-After to the poll gate.
    const current = this.deps.readings.current.claude
    if (
      fresh.status !== 'ok' &&
      fresh.status !== 'unavailable' &&
      fresh.usageMetadata?.failureKind !== 'missing-credentials' &&
      !hasNoClaudePlan(fresh) &&
      !isClaudeNonSubscriptionUsage(fresh) &&
      current &&
      !hasKnownProvenanceChange(current, fresh) &&
      isLiveClaudeUsageFresh(current)
    ) {
      const retryAtMs = fresh.usageMetadata?.retryAtMs
      return retryAtMs
        ? { ...current, usageMetadata: { ...current.usageMetadata, retryAtMs } }
        : current
    }
    // Setup-token/no-OAuth-scope sign-ins can only update via live statusline; keep non-reset live windows.
    const keptLive = keepLiveClaudeOnMissingOAuthScope(fresh, current, Date.now())
    return keptLive ?? withoutEndlessClaudeWait(this.mergeAlongsideLive(fresh, previous, current))
  }

  mergeAlongsideLive(
    fresh: ProviderRateLimits,
    before: ProviderRateLimits | null,
    current: ProviderRateLimits | null
  ): ProviderRateLimits {
    return mergeFetchAlongsideLive({
      fresh,
      before,
      current,
      now: Date.now(),
      applyStalePolicy: (next, prev) => applyStalePolicy(next, prev)
    })
  }

  rememberLogin(
    authPreparation: ClaudeRuntimeAuthPreparation | undefined,
    claudeGeneration: number,
    claudeTarget: NormalizedClaudeAccountSelectionTarget
  ): void {
    // A switch during resolver await invalidates attribution; never restore the outgoing configDir.
    if (claudeGeneration !== this.generation || !isSameUsageTarget(claudeTarget, this.target)) {
      return
    }
    if (authPreparation?.provenance === 'profile:unavailable' || authPreparation?.usageError) {
      this.liveUsage = null
      this.login = null
      return
    }
    const snapshot = {
      // System Default uses the user config folder without injecting a managed one.
      configDir: normalizeClaudeConfigDir(
        authPreparation?.envPatch.CLAUDE_CONFIG_DIR ??
          getClaudeProfileRouter()?.userConfigDir() ??
          readUserClaudeConfigDir(process.env)
      ),
      home: authPreparation?.configDir,
      holdKey: resolveClaudeUsageHomeKey(authPreparation),
      provenance: authPreparation?.provenance ?? 'system',
      readingAccount: authPreparation?.readingAccount
    }
    if (
      this.liveUsage?.usageMetadata?.authProvenance !== snapshot.provenance ||
      (this.login && snapshot.configDir !== this.login.configDir)
    ) {
      this.liveUsage = null
    }
    const last = this.login
    this.login =
      last?.provenance === snapshot.provenance && last.configDir === snapshot.configDir
        ? { ...snapshot, checkedAt: last.checkedAt }
        : snapshot
  }

  watchedConfigDir(authPreparation?: ClaudeRuntimeAuthPreparation): string | null | undefined {
    return this.login ? this.login.configDir : authPreparation?.configDir
  }

  /** Where the watched login is kept, named by its source: the usage read's own location. */
  watchedLogin(authPreparation?: ClaudeRuntimeAuthPreparation): ClaudeWindowsLoginLocation {
    const location = resolveClaudeOAuthCredentialReadOptions(authPreparation, () =>
      getClaudeProfileRouter()?.userConfigDir()
    )
    return {
      ...location,
      // An account that needs a new sign-in has no launch environment, but its folder still names it.
      ...(authPreparation?.provenance.startsWith('profile:')
        ? { keychainConfigDir: authPreparation.configDir }
        : {}),
      launchEnv: () => resolveLoginShellEnvironment({ cachedOnly: true }).catch(() => null)
    }
  }

  rememberReadingSource(
    target: NormalizedClaudeAccountSelectionTarget,
    home: string | null | undefined,
    provenance: string
  ): void {
    this.readingSource = nextReadingSource(this.readingSource, target, home, provenance)
  }

  forgetObservations(): void {
    this.readingSource = undefined
    this.deps.credentialWatcher.clear('claude')
    this.login = null
    this.liveUsage = null
  }
}
