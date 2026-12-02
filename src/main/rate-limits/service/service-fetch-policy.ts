import { RateLimitServiceFetchTargets } from './service-fetch-targets'
import { hasKnownProvenanceChange, withoutResetWindows } from './service-result-policy'
import {
  LIVE_CLAUDE_INGEST_DEDUPE_MS,
  MIN_REFETCH_MS,
  normalizeClaudeConfigDir,
  type ActiveRateLimitProvider,
  type GatedUsageProvider,
  type ProviderUsagePolicy
} from './service-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type { NormalizedClaudeAccountSelectionTarget } from '../../claude-accounts/selection/runtime-selection'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  isSameClaudeUsageReset,
  isSameClaudeUsageWindow,
  isStaleClaudeUsageWindow,
  mapClaudeUsageWindow
} from '../providers/claude/claude-usage-window'
import { claudeOAuthUsageDisabledResult } from '../providers/claude/claude-usage-result'
import {
  ClaudeLiveUsageSessionReports,
  type ClaudeLiveUsageWindowKind
} from '../providers/claude/claude-live-usage-session-reports'
import { readUserClaudeConfigDir } from '../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { isSameUsageSlot } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import { withUsageReadingAccount } from '../providers/usage-reading-account'
import { liveUsageHomeKey } from './live-usage-account'
import { readCodexAccountRateLimits } from '../providers/codex/codex-rate-limit-window-classification'
import { mapCodexRpcRateLimits } from '../providers/codex/codex-rpc-rate-limit-mapper'
import { isCodexUsageSignInRequired } from '../../../shared/agent-accounts/codex/codex-auth-errors'

export abstract class RateLimitServiceFetchPolicy extends RateLimitServiceFetchTargets {
  private readonly claudeSessionReports = new ClaudeLiveUsageSessionReports()
  private readonly codexLiveNotifications = new WeakSet<object>()
  private readonly livePublishedAt = new WeakMap<ProviderRateLimits, number>()

  protected isClaudeOAuthUsageEnabled(): boolean {
    return this.claudeOAuthUsageEnabledResolver?.() ?? true
  }

  protected getProviderUsagePolicy(provider: GatedUsageProvider): ProviderUsagePolicy {
    return this.providerUsageGate.getPolicy(provider, this.usageViewers > 0)
  }

  protected isProviderUsageEnabled(provider: GatedUsageProvider): boolean {
    return this.providerUsageGate.isEnabled(provider, this.usageViewers > 0)
  }

  protected isProviderActiveForPolling(provider: ActiveRateLimitProvider): boolean {
    return this.providerUsageGate.isActiveForPolling(provider, this.usageViewers > 0)
  }

  protected providerUsageAbortSignal(provider: GatedUsageProvider): AbortSignal {
    return this.providerUsageGate.signal(provider)
  }

  protected providerUsageFetchSignal(
    provider: GatedUsageProvider,
    cycleSignal: AbortSignal
  ): AbortSignal {
    return this.providerUsageGate.fetchSignal(provider, cycleSignal)
  }

  protected abortProviderUsage(provider: GatedUsageProvider): void {
    this.providerUsageGate.abort(provider)
  }

  protected claudeUsageFetchSignal(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([
      signal,
      this.claudeUsageAbortController.signal,
      this.providerUsageAbortSignal('claude')
    ])
  }

  protected claudeUsageWithoutOAuth(): ProviderRateLimits {
    const live = this.liveClaudeUsage ? withoutResetWindows(this.liveClaudeUsage, Date.now()) : null
    return live?.session || live?.weekly ? live : claudeOAuthUsageDisabledResult()
  }

  protected claudeStateAtCycleStart(limits: ProviderRateLimits | null): ProviderRateLimits {
    if (!this.isProviderUsageEnabled('claude')) {
      return limits?.updatedAt ? limits : providerDisabledUsageSnapshot('claude')
    }
    return this.isClaudeOAuthUsageEnabled()
      ? this.withFetchingStatus(limits, 'claude')
      : this.claudeUsageWithoutOAuth()
  }

  // Retry-After remains binding even when live posts restore ok display; early polls waste budget and prolong 429s.
  protected isRetryAfterActive(limits: ProviderRateLimits | null): boolean {
    return Boolean(limits?.usageMetadata?.retryAtMs && limits.usageMetadata.retryAtMs > Date.now())
  }

  // A live receipt preserves display, not proof of selected-account freshness.
  protected isLiveClaudeUsageFresh(limits: ProviderRateLimits | null): boolean {
    return Boolean(
      limits?.status === 'ok' &&
      limits.usageMetadata?.source === 'live-session' &&
      Date.now() - limits.updatedAt < MIN_REFETCH_MS
    )
  }

  // Claude's Retry-After and Antigravity's interactive sign-in hold bind automated checks; user refreshes may pass.
  protected shouldSkipAutomatedFetch(
    provider: ActiveRateLimitProvider,
    limits: ProviderRateLimits | null
  ): boolean {
    return (provider === 'claude' || provider === 'antigravity') && this.isRetryAfterActive(limits)
  }

  protected resolveClaudeFetchApply(
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ): ProviderRateLimits {
    if (!this.isClaudeOAuthUsageEnabled()) {
      return this.claudeUsageWithoutOAuth()
    }
    this.lastClaudeCheckCompletedAt = fresh.updatedAt
    // Failed OAuth must preserve newer live display while forwarding Retry-After to the poll gate.
    const current = this.state.claude
    if (fresh.status !== 'ok' && current && this.isLiveClaudeUsageFresh(current)) {
      const retryAtMs = fresh.usageMetadata?.retryAtMs
      return retryAtMs
        ? { ...current, usageMetadata: { ...current.usageMetadata, retryAtMs } }
        : current
    }
    return this.applyFetchAlongsideLive(fresh, previous, current)
  }

  protected applyFetchAlongsideLive(
    fresh: ProviderRateLimits,
    before: ProviderRateLimits | null,
    current: ProviderRateLimits | null
  ): ProviderRateLimits {
    if (
      !current ||
      current === before ||
      current.usageMetadata?.source !== 'live-session' ||
      hasKnownProvenanceChange(current, fresh) ||
      fresh.status === 'unavailable' ||
      (fresh.provider === 'codex' && isCodexUsageSignInRequired(fresh))
    ) {
      return this.applyStalePolicy(fresh, before)
    }
    // The request was already running when the provider sent these windows.
    const live = withoutResetWindows(current, Date.now())
    const settled = this.applyStalePolicy(fresh, live)
    return {
      ...settled,
      session: live.session ?? settled.session,
      weekly: live.weekly ?? settled.weekly,
      monthly: live.session || live.weekly ? settled.monthly : (live.monthly ?? settled.monthly),
      updatedAt: live.updatedAt,
      usageMetadata: {
        ...settled.usageMetadata,
        source: 'live-session',
        lastSuccessfulSource: 'live-session',
        readingAccount: live.usageMetadata?.readingAccount ?? settled.usageMetadata?.readingAccount
      }
    }
  }

  protected rememberClaudeAuthSnapshot(
    authPreparation: ClaudeRuntimeAuthPreparation | undefined,
    claudeGeneration: number,
    claudeTarget: NormalizedClaudeAccountSelectionTarget
  ): void {
    // A switch during resolver await invalidates attribution; never restore the outgoing configDir.
    if (
      claudeGeneration !== this.claudeFetchGeneration ||
      !this.isSameClaudeTarget(claudeTarget, this.claudeFetchTarget)
    ) {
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
      provenance: authPreparation?.provenance ?? 'system',
      readingAccount: authPreparation?.readingAccount
    }
    if (
      this.liveClaudeUsage?.usageMetadata?.authProvenance !== snapshot.provenance ||
      (this.lastClaudeAuthSnapshot && snapshot.configDir !== this.lastClaudeAuthSnapshot.configDir)
    ) {
      this.liveClaudeUsage = null
    }
    this.lastClaudeAuthSnapshot = snapshot
  }

  ingestLiveClaudeRateLimits(event: ClaudeStatusLineRateLimits): void {
    if (this.publicationStopped || !this.isProviderUsageEnabled('claude')) {
      return
    }
    const configDir = normalizeClaudeConfigDir(event.configDir)
    const key = event.configDir && liveUsageHomeKey(event.configDir)
    const selectedSnapshot = this.lastClaudeAuthSnapshot
    const slot = event.configDir
      ? this.resolveLiveUsageAccount('claude', event.configDir)
      : undefined
    const matchesSelected =
      slot?.selectedOnHost !== false &&
      (configDir === selectedSnapshot?.configDir ||
        (key &&
          selectedSnapshot?.configDir &&
          key === liveUsageHomeKey(selectedSnapshot.configDir)))
    const active =
      matchesSelected ||
      (!selectedSnapshot && this.claudeFetchTarget.runtime === 'host' && slot?.selectedOnHost)
    const accountId = slot?.account.accountId
    const snapshot =
      (matchesSelected ? selectedSnapshot : null) ??
      (slot && accountId
        ? {
            configDir: key || configDir,
            home: event.configDir ?? undefined,
            provenance: `profile:${accountId}`,
            readingAccount: slot.account
          }
        : null)
    if (!snapshot) {
      return
    }
    const cacheId = active ? null : accountId
    if (!active && (!cacheId || slot?.selectedOnHost)) {
      return
    }
    const cached = cacheId ? this.inactiveClaudeCache.get(cacheId) : this.state.claude
    const previous =
      !snapshot.readingAccount ||
      isSameUsageSlot(
        cached?.usageMetadata?.readingAccount ?? cached?.usageMetadata?.attemptedAccount,
        snapshot.readingAccount
      )
        ? cached
        : null
    const now = Date.now()
    const reportHome = key || snapshot.configDir
    // Pair paneKey with sessionId so a conversation resumed in two panes cannot interleave into a fake reset.
    const reporterKey = event.sessionId
      ? event.paneKey
        ? JSON.stringify([event.paneKey, event.sessionId])
        : event.sessionId
      : null
    const sessionReports = this.claudeSessionReports
    // An idle session's older snapshot must not roll back newer account usage.
    const keepIfNewer = (
      kind: ClaudeLiveUsageWindowKind,
      incoming: RateLimitWindow | null,
      current: RateLimitWindow | null | undefined
    ): RateLimitWindow | null => {
      if (!incoming) {
        return null
      }
      if (incoming.resetsAt !== null && incoming.resetsAt <= now) {
        return null
      }
      const reset = sessionReports.recordReset(reporterKey, reportHome, kind, incoming, now)
      if (
        current &&
        sessionReports.isUnchanged(reporterKey, reportHome, kind, incoming) &&
        !isSameClaudeUsageWindow(current, incoming) &&
        sessionReports.isResetWindow(reportHome, kind, incoming, now)
      ) {
        return null
      }
      if (
        (isStaleClaudeUsageWindow(current, incoming, now) ||
          (current && incoming.resetsAt === null && incoming.usedPercent < current.usedPercent)) &&
        !(reset && isSameClaudeUsageReset(current?.resetsAt ?? null, incoming.resetsAt))
      ) {
        return null
      }
      return isSameClaudeUsageWindow(current ?? null, incoming) ? (current ?? null) : incoming
    }
    const incomingSession = mapClaudeUsageWindow(event.fiveHour ?? undefined, 300)
    const incomingWeekly = mapClaudeUsageWindow(event.sevenDay ?? undefined, 10080)
    const freshSession = keepIfNewer('session', incomingSession, previous?.session)
    const freshWeekly = keepIfNewer('weekly', incomingWeekly, previous?.weekly)
    if (reporterKey !== null) {
      sessionReports.remember(
        reporterKey,
        reportHome,
        {
          session: incomingSession,
          weekly: incomingWeekly
        },
        now
      )
    }
    if (!freshSession && !freshWeekly) {
      return
    }
    // Kept snapshots can outlive a reset; never relabel a past-reset window as live.
    const inherited = previous ? withoutResetWindows(previous, now) : null
    // Statusline posts carry no plan; keep the one read for this same login, with its account.
    const sameLogin = inherited?.usageMetadata?.authProvenance === snapshot.provenance
    // Partial statusline payloads leave unreported windows unchanged.
    const session = freshSession ?? inherited?.session ?? null
    const weekly = freshWeekly ?? inherited?.weekly ?? null
    // Stale posts that repeat the surviving window must not refresh live-feed age.
    const droppedStale = (incomingSession && !freshSession) || (incomingWeekly && !freshWeekly)
    if (
      droppedStale &&
      isSameClaudeUsageWindow(previous?.session ?? null, session) &&
      isSameClaudeUsageWindow(previous?.weekly ?? null, weekly)
    ) {
      return
    }
    const readingAccount =
      snapshot.readingAccount ?? (sameLogin ? inherited.usageMetadata?.readingAccount : undefined)
    if (active) {
      const priorLive = this.liveClaudeUsage ? withoutResetWindows(this.liveClaudeUsage, now) : null
      this.liveClaudeUsage = {
        provider: 'claude',
        session: freshSession ?? priorLive?.session ?? null,
        weekly: freshWeekly ?? priorLive?.weekly ?? null,
        updatedAt: now,
        error: null,
        status: 'ok',
        usageMetadata: {
          source: 'live-session',
          lastSuccessfulSource: 'live-session',
          authProvenance: snapshot.provenance,
          ...(snapshot.readingAccount ? { readingAccount: snapshot.readingAccount } : {})
        }
      }
      this.rememberUsageReadingAccount(
        'claude',
        this.claudeFetchTarget,
        snapshot.home,
        snapshot.provenance
      )
    }
    if (
      previous?.status === 'ok' &&
      previous.usageMetadata?.source === 'live-session' &&
      (cacheId || now - previous.updatedAt < LIVE_CLAUDE_INGEST_DEDUPE_MS) &&
      isSameClaudeUsageWindow(previous.session, session) &&
      isSameClaudeUsageWindow(previous.weekly, weekly)
    ) {
      this.publishPendingLiveUsage(previous, now)
      return
    }
    this.applyLiveUsage(
      {
        provider: 'claude',
        session,
        weekly,
        // Statusline lacks Fable scope and credits; retain the latest OAuth values for this same login.
        fableWeekly: sameLogin ? (inherited.fableWeekly ?? null) : null,
        extraUsage: sameLogin ? (inherited.extraUsage ?? null) : null,
        ...(sameLogin && inherited.planType ? { planType: inherited.planType } : {}),
        updatedAt: now,
        error: null,
        status: 'ok',
        usageMetadata: {
          source: 'live-session',
          lastSuccessfulSource: 'live-session',
          credentialSource: previous?.usageMetadata?.credentialSource,
          retryAtMs: previous?.usageMetadata?.retryAtMs,
          authProvenance: snapshot.provenance,
          ...(readingAccount ? { readingAccount } : {})
        }
      },
      'claude',
      cacheId,
      previous
    )
  }

  ingestLiveCodexRateLimits(home: string, payload: object): void {
    if (
      this.publicationStopped ||
      this.codexLiveNotifications.has(payload) ||
      !this.isProviderUsageEnabled('codex')
    ) {
      return
    }
    // Shared servers hand the same account notification to each attached chat.
    this.codexLiveNotifications.add(payload)
    const slot = this.resolveLiveUsageAccount('codex', home)
    const rateLimits = slot && readCodexAccountRateLimits(payload)
    if (!slot || !rateLimits) {
      return
    }
    if (slot.selectedOnHost && this.codexFetchTarget.runtime !== 'host') {
      return
    }
    const fresh = mapCodexRpcRateLimits({ rateLimits })
    const cacheId = slot.selectedOnHost
      ? null
      : (slot.account.accountId ?? HOST_SYSTEM_DEFAULT_USAGE_IDS.codex)
    const cached = cacheId ? this.inactiveCodexCache.get(cacheId) : this.state.codex
    const previous = isSameUsageSlot(
      cached?.usageMetadata?.readingAccount ?? cached?.usageMetadata?.attemptedAccount,
      slot.account
    )
      ? (cached ?? null)
      : null
    const keepIfNewer = (
      incoming: RateLimitWindow | null | undefined,
      current: RateLimitWindow | null | undefined
    ): RateLimitWindow | null => {
      const now = fresh.updatedAt
      const live = current && (current.resetsAt === null || current.resetsAt > now) ? current : null
      if (
        !incoming ||
        (incoming.resetsAt !== null && incoming.resetsAt <= now) ||
        (live &&
          ((live.resetsAt !== null &&
            (incoming.resetsAt === null || incoming.resetsAt < live.resetsAt)) ||
            (incoming.resetsAt === live.resetsAt && incoming.usedPercent < live.usedPercent)))
      ) {
        return live
      }
      return live?.resetsAt === incoming.resetsAt && live.usedPercent === incoming.usedPercent
        ? live
        : incoming
    }
    const session = keepIfNewer(fresh.session, previous?.session)
    const weekly = keepIfNewer(fresh.weekly, previous?.weekly)
    const monthly = session || weekly ? null : keepIfNewer(fresh.monthly, previous?.monthly)
    if (!session && !weekly && !monthly) {
      return
    }
    if (
      previous?.status === 'ok' &&
      session === previous.session &&
      weekly === previous.weekly &&
      monthly === (previous.monthly ?? null)
    ) {
      this.publishPendingLiveUsage(previous, fresh.updatedAt)
      return
    }
    this.applyLiveUsage(
      withUsageReadingAccount(
        {
          ...previous,
          ...fresh,
          planType:
            fresh.planType && fresh.planType !== 'unknown' ? fresh.planType : previous?.planType,
          session,
          weekly,
          monthly,
          usageMetadata: { source: 'live-session', lastSuccessfulSource: 'live-session' }
        },
        slot.account
      ),
      'codex',
      cacheId,
      previous
    )
  }

  private applyLiveUsage(
    reading: ProviderRateLimits,
    provider: 'claude' | 'codex',
    cacheId: string | null | undefined,
    previous: ProviderRateLimits | null | undefined
  ): void {
    if (cacheId) {
      const cache = provider === 'claude' ? this.inactiveClaudeCache : this.inactiveCodexCache
      cache.set(cacheId, reading)
    } else {
      this.activeFailureStreakByProvider[provider] = 0
      this.state = { ...this.state, [provider]: reading }
    }
    const last = previous && this.livePublishedAt.get(previous)
    if (last != null && reading.updatedAt >= last && reading.updatedAt - last < 1000) {
      // Keep the newest snapshot readable. The next report outside the burst can publish it.
      this.livePublishedAt.set(reading, last)
      return
    }
    this.livePublishedAt.set(reading, reading.updatedAt)
    this.pushToRenderer(true)
  }

  private publishPendingLiveUsage(reading: ProviderRateLimits, now: number): void {
    const last = this.livePublishedAt.get(reading)
    if (last !== undefined && last < reading.updatedAt && now - last >= 1000) {
      this.livePublishedAt.set(reading, now)
      this.pushToRenderer(true)
    }
  }
}
