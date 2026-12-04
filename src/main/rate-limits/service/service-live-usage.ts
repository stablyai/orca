import { RateLimitServiceFetchTargets } from './service-fetch-targets'
import { withoutResetWindows } from './service-result-policy'
import { LIVE_CLAUDE_INGEST_DEDUPE_MS, normalizeClaudeConfigDir } from './service-types'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import {
  isSameClaudeUsageReset,
  isSameClaudeUsageWindow,
  isStaleClaudeUsageWindow,
  mapClaudeUsageWindow
} from '../providers/claude/claude-usage-window'
import {
  ClaudeLiveUsageSessionReports,
  type ClaudeLiveUsageWindowKind
} from '../providers/claude/claude-live-usage-session-reports'
import { isSameUsageSlot } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  liveUsageHomeKey,
  type LiveUsageAccountResolver,
  type LiveUsageProvider
} from '../../providers/accounts/provider-live-usage-accounts'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import {
  mergeCodexFetchAlongsideLive,
  mergeCodexLiveUsage,
  type CodexFieldObservedAt
} from '../providers/codex/codex-live-usage-merge'

type LiveUsageAccount = NonNullable<ReturnType<LiveUsageAccountResolver>>

export abstract class RateLimitServiceLiveUsage extends RateLimitServiceFetchTargets {
  private readonly claudeSessionReports = new ClaudeLiveUsageSessionReports()
  private readonly codexFieldObservedAt = new WeakMap<ProviderRateLimits, CodexFieldObservedAt>()
  protected lastCodexCheckCompletedAt: number | null = null
  protected resolveLiveUsageAccount: LiveUsageAccountResolver = () => undefined

  ingestLiveClaudeRateLimits(event: ClaudeStatusLineRateLimits): void {
    this.acceptLiveClaudeRateLimits(event)
  }

  protected acceptLiveClaudeRateLimits(
    event: ClaudeStatusLineRateLimits,
    slot?: LiveUsageAccount
  ): void {
    const configDir = normalizeClaudeConfigDir(event.configDir)
    const snapshot = slot
      ? {
          configDir,
          home: event.configDir ?? undefined,
          provenance: `profile:${slot.account.accountId}`,
          readingAccount: slot.account
        }
      : this.lastClaudeAuthSnapshot
    // Raw status-line receipts carry no launch revision and stay scoped to the selected home.
    if (
      !snapshot ||
      this.publicationStopped ||
      configDir !== snapshot.configDir ||
      (slot?.selectedOnHost && this.claudeFetchTarget.runtime !== 'host')
    ) {
      return
    }
    const cacheId = slot && !slot.selectedOnHost ? slot.account.accountId : null
    const cached = cacheId
      ? this.inactiveClaudeCache.get(cacheId)
      : this.state.claude === providerDisabledUsageSnapshot('claude')
        ? this.providerUsageGate.peekSuspendedReading('claude')
        : this.state.claude
    const previous =
      !slot ||
      isSameUsageSlot(
        cached?.usageMetadata?.readingAccount ?? cached?.usageMetadata?.attemptedAccount,
        slot.account
      )
        ? cached
        : null
    const now = Date.now()
    const reportHome =
      slot && configDir ? (liveUsageHomeKey(configDir) ?? configDir) : snapshot.configDir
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
    if (cacheId === null) {
      const priorLive =
        this.liveClaudeUsage?.usageMetadata?.authProvenance === snapshot.provenance
          ? withoutResetWindows(this.liveClaudeUsage, now)
          : null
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
      !slot
    )
  }

  protected acceptLiveCodexRateLimits(event: unknown, slot: LiveUsageAccount, home: string): void {
    if (
      this.publicationStopped ||
      (slot.selectedOnHost && this.codexFetchTarget.runtime !== 'host')
    ) {
      return
    }
    const cacheId = slot.selectedOnHost
      ? null
      : (slot.account.accountId ?? HOST_SYSTEM_DEFAULT_USAGE_IDS.codex)
    const cached = cacheId
      ? this.inactiveCodexCache.get(cacheId)
      : this.state.codex === providerDisabledUsageSnapshot('codex')
        ? this.providerUsageGate.peekSuspendedReading('codex')
        : this.state.codex
    const previous = isSameUsageSlot(
      cached?.usageMetadata?.readingAccount ?? cached?.usageMetadata?.attemptedAccount,
      slot.account
    )
      ? (cached ?? null)
      : null
    const merged = mergeCodexLiveUsage({
      event,
      previous,
      previousObserved: previous ? this.codexFieldObservedAt.get(previous) : undefined,
      account: slot.account,
      now: Date.now(),
      dedupeMs: LIVE_CLAUDE_INGEST_DEDUPE_MS
    })
    if (!merged || merged.rateLimits === null) {
      if (merged && previous) {
        this.codexFieldObservedAt.set(previous, merged.refreshObservedAt)
      }
      return
    }
    if (cacheId === null) {
      const prov = this.getCodexProvenance(
        this.codexFetchTarget,
        slot.account.accountId ? home : null
      )
      this.rememberUsageReadingAccount('codex', this.codexFetchTarget, home, prov)
    }
    this.codexFieldObservedAt.set(merged.rateLimits, merged.fieldObservedAt)
    this.applyLiveUsage(merged.rateLimits, 'codex', cacheId)
  }

  protected resolveCodexFetchApply(
    fresh: ProviderRateLimits,
    before: ProviderRateLimits | null,
    current: ProviderRateLimits | null,
    startedAt: number,
    recordActiveCheck = false
  ): ProviderRateLimits {
    if (recordActiveCheck) {
      this.lastCodexCheckCompletedAt = fresh.updatedAt
    }
    const merged = mergeCodexFetchAlongsideLive({
      fresh,
      before,
      beforeObserved: before ? this.codexFieldObservedAt.get(before) : undefined,
      current,
      currentObserved: current ? this.codexFieldObservedAt.get(current) : undefined,
      startedAt,
      now: Date.now(),
      applyStalePolicy: (next, prev) => this.applyStalePolicy(next, prev)
    })
    if (merged.fieldObservedAt) {
      this.codexFieldObservedAt.set(merged.rateLimits, merged.fieldObservedAt)
    }
    return merged.rateLimits
  }

  private applyLiveUsage(
    rateLimits: ProviderRateLimits,
    provider: LiveUsageProvider,
    accountId: string | null,
    includeLegacyStream = false
  ): void {
    let isFetching = false
    if (accountId !== null) {
      const cache = provider === 'claude' ? this.inactiveClaudeCache : this.inactiveCodexCache
      const fetching =
        provider === 'claude' ? this.inactiveClaudeFetching : this.inactiveCodexFetching
      cache.set(accountId, rateLimits)
      isFetching = fetching.has(accountId)
    } else {
      this.activeFailureStreakByProvider[provider] = 0
      this.state = { ...this.state, [provider]: rateLimits }
    }
    if (rateLimits.usageMetadata?.readingAccount?.runtime === 'host') {
      this.notifySwitchUsage(provider)
    }
    this.publishAccountUsage({ provider, accountId, rateLimits, isFetching }, includeLegacyStream)
  }
}
