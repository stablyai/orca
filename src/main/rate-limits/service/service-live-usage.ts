import { RateLimitServiceFetchTargets } from './service-fetch-targets'
import { localAccountRuntimeTargetKey } from '../../../shared/agent-accounts/local-account-runtime'
import { withoutResetWindows } from './service-result-policy'
import { LIVE_CLAUDE_INGEST_DEDUPE_MS, normalizeClaudeConfigDir } from './service-types'
import type {
  ProviderRateLimits,
  RateLimitWindow,
  UsageReadingAccount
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

type LiveUsageAccount = NonNullable<ReturnType<LiveUsageAccountResolver>>

export function matchesClaudeUsageAccount(
  reading: ProviderRateLimits | null | undefined,
  snapshot: { readingAccount?: UsageReadingAccount; provenance: string }
): boolean {
  const metadata = reading?.usageMetadata
  const account = metadata?.readingAccount ?? metadata?.attemptedAccount
  return account || snapshot.readingAccount
    ? isSameUsageSlot(account, snapshot.readingAccount)
    : metadata?.authProvenance === snapshot.provenance
}

export abstract class RateLimitServiceLiveUsage extends RateLimitServiceFetchTargets {
  private readonly claudeSessionReports = new ClaudeLiveUsageSessionReports()
  private resolveLiveUsageAccount: LiveUsageAccountResolver = () => undefined

  setLiveUsageAccountResolver(resolver: LiveUsageAccountResolver): void {
    this.resolveLiveUsageAccount = resolver
  }

  bindClaudeRateLimits(
    home: string,
    accountId: string
  ): ((event: ClaudeStatusLineRateLimits) => void) | undefined {
    const launched = this.resolveLiveUsageAccount('claude', home)
    if (!launched?.account.accountId) {
      return undefined
    }
    return (event) => {
      if (
        !this.accountUsageDeltasEnabled() ||
        this.publicationStopped ||
        !this.isProviderUsageEnabled('claude')
      ) {
        return
      }
      const current = this.resolveLiveUsageAccount('claude', home)
      if (
        current?.account.accountId === launched.account.accountId &&
        current.account.accountId === accountId &&
        current.credentialRevision === launched.credentialRevision
      ) {
        this.acceptLiveClaudeRateLimits(event, current)
      }
    }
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
    const previous = matchesClaudeUsageAccount(cached, snapshot) ? cached : null
    const now = Date.now()
    const reportHome =
      snapshot.readingAccount?.runtime === 'wsl'
        ? JSON.stringify([localAccountRuntimeTargetKey(snapshot.readingAccount), snapshot.home])
        : slot && configDir
          ? (liveUsageHomeKey(configDir) ?? configDir)
          : snapshot.configDir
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
    const readingAccount = snapshot.readingAccount
    if (cacheId === null) {
      const priorLive =
        this.liveClaudeUsage?.usageMetadata?.authProvenance === snapshot.provenance &&
        matchesClaudeUsageAccount(this.liveClaudeUsage, snapshot)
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
    const fableWeekly = sameLogin ? (inherited.fableWeekly ?? null) : null
    const liveByLimit = new Map([
      ['five_hour', [session, previous?.session]],
      ['seven_day', [weekly, previous?.weekly]],
      ['seven_day_overage_included', [fableWeekly, previous?.fableWeekly]]
    ])
    const didWindowRollOver = (
      next: RateLimitWindow | null,
      prev: RateLimitWindow | null | undefined
    ): boolean =>
      Boolean(
        next &&
        prev &&
        (next.usedPercent < prev.usedPercent ||
          (typeof prev.resetsAt === 'number' &&
            typeof next.resetsAt === 'number' &&
            next.resetsAt > prev.resetsAt + 60_000))
      )
    const didWindowReset = (
      next: RateLimitWindow | null,
      prev: RateLimitWindow | null | undefined
    ): boolean => Boolean(next && (next.usedPercent <= 0 || didWindowRollOver(next, prev)))
    const inheritedExhausted = inherited?.claudeResetGrants?.exhausted ?? []
    const retainedExhausted = inheritedExhausted.filter((limit) => {
      const pair = liveByLimit.get(limit)
      return !pair || (pair[0] ? !didWindowReset(pair[0], pair[1]) : !pair[1])
    })
    const clearedExhausted =
      inheritedExhausted.length > 0
        ? retainedExhausted.length === 0
        : didWindowRollOver(session, previous?.session) ||
          didWindowRollOver(weekly, previous?.weekly)
    const claudeResetGrants =
      sameLogin && inherited.claudeResetGrants
        ? {
            ...inherited.claudeResetGrants,
            exhausted: retainedExhausted,
            ...(clearedExhausted ? { atLimit: false } : {})
          }
        : undefined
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
