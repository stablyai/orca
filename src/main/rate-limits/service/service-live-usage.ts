import { RateLimitServiceFetchTargets } from './service-fetch-targets'
import { hasUsageWindows, withoutResetWindows } from './service-result-policy'
import { LIVE_CLAUDE_INGEST_DEDUPE_MS, normalizeClaudeConfigDir } from './service-types'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import {
  isSameClaudeUsageWindow,
  mapClaudeUsageWindow
} from '../providers/claude/claude-usage-window'
import { ClaudeLiveUsageSessionReports } from '../providers/claude/claude-live-usage-session-reports'
import {
  reconcileLiveClaudeResetGrants,
  selectLiveClaudeWindows
} from '../providers/claude/claude-live-window-selection'
import { isSameUsageSlot } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  liveUsageHomeKey,
  type LiveUsageAccountResolver,
  type LiveUsageProvider
} from '../../providers/accounts/provider-live-usage-accounts'

type LiveUsageAccount = NonNullable<ReturnType<LiveUsageAccountResolver>>

export abstract class RateLimitServiceLiveUsage extends RateLimitServiceFetchTargets {
  protected readonly claudeSessionReports = new ClaudeLiveUsageSessionReports()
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
    const activityAt =
      typeof event.lastActivityAt === 'number' && event.lastActivityAt > 0
        ? Math.min(now, event.lastActivityAt)
        : now
    const reportHome =
      slot && configDir ? (liveUsageHomeKey(configDir) ?? configDir) : snapshot.configDir
    // Pair paneKey with sessionId so a conversation resumed in two panes cannot interleave into a fake reset.
    const reporterKey = event.sessionId
      ? event.paneKey
        ? JSON.stringify([event.paneKey, event.sessionId])
        : event.sessionId
      : null
    // Idle statuslines whose last turn ended before the current reading only seed session baselines.
    if (previous?.status === 'ok' && hasUsageWindows(previous) && activityAt < previous.updatedAt) {
      this.claudeSessionReports.remember(
        reporterKey,
        reportHome,
        {
          session: mapClaudeUsageWindow(event.fiveHour ?? undefined, 300),
          weekly: mapClaudeUsageWindow(event.sevenDay ?? undefined, 10080),
          apiDurationMs: event.apiDurationMs
        },
        activityAt
      )
      return
    }
    const { incomingSession, incomingWeekly, freshSession, freshWeekly, unchangedRepeat } =
      selectLiveClaudeWindows({
        event,
        previous,
        reporterKey,
        reportHome,
        hasBoundSlot: Boolean(slot),
        sessionReports: this.claudeSessionReports,
        now,
        activityAt
      })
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
    // Stale or unchanged idle posts that repeat the surviving window must not refresh live-feed age.
    const droppedStale = (incomingSession && !freshSession) || (incomingWeekly && !freshWeekly)
    if (
      (droppedStale ||
        (previous?.status === 'ok' &&
          (unchangedRepeat ||
            (previous.usageMetadata?.source === 'live-session' &&
              (cacheId || activityAt - previous.updatedAt < LIVE_CLAUDE_INGEST_DEDUPE_MS))))) &&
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
        updatedAt: activityAt,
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
    const fableWeekly = sameLogin ? (inherited.fableWeekly ?? null) : null
    const claudeResetGrants = reconcileLiveClaudeResetGrants({
      sameLogin,
      inherited,
      previous,
      session,
      weekly,
      fableWeekly
    })
    this.applyLiveUsage(
      {
        provider: 'claude',
        session,
        weekly,
        // Statusline lacks Fable scope and credits; retain the latest OAuth values for this same login.
        fableWeekly,
        extraUsage: sameLogin ? (inherited.extraUsage ?? null) : null,
        ...(sameLogin && inherited.planType ? { planType: inherited.planType } : {}),
        ...(claudeResetGrants ? { claudeResetGrants } : {}),
        ...(sameLogin && inherited.rateLimitResetCredits
          ? { rateLimitResetCredits: inherited.rateLimitResetCredits }
          : {}),
        updatedAt: activityAt,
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
    this.recordUsageReading(rateLimits, accountId)
    this.publishAccountUsage({ provider, accountId, rateLimits, isFetching }, includeLegacyStream)
  }
}
