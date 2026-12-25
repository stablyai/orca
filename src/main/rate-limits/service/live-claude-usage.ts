import { isSameUsageSlot } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  liveUsageHomeKey,
  type LiveUsageAccountResolver
} from '../../providers/accounts/provider-live-usage-accounts'
import {
  ClaudeLiveUsageSessionReports,
  type ClaudeLiveUsageWindowKind
} from '../providers/claude/claude-live-usage-session-reports'
import {
  isSameClaudeUsageReset,
  isSameClaudeUsageWindow,
  isStaleClaudeUsageWindow,
  mapClaudeUsageWindow
} from '../providers/claude/claude-usage-window'
import type { ActiveReadings } from './active-readings'
import type { ClaudeUsageAccount } from './claude-usage-account'
import type { FailureBackoff } from './failure-backoff'
import type { InactiveClaudeUsage } from './inactive-claude-usage'
import type { ProviderUsageGate } from './provider-usage-gate'
import { liveSince, replacesRetained, retainObservedWindow as retain } from './service-live-merge'
import { withoutResetWindows } from './service-result-policy'
import { LIVE_CLAUDE_INGEST_DEDUPE_MS, normalizeClaudeConfigDir } from './service-types'
import type { UsageReadingHistory } from './usage-reading-history'
import type { UsageStatePublisher } from './usage-state-publisher'

type LiveUsageAccount = NonNullable<ReturnType<LiveUsageAccountResolver>>

/** Usage that running Claude terminals report in their status line. */
export class LiveClaudeUsage {
  private readonly claudeSessionReports = new ClaudeLiveUsageSessionReports()
  resolveAccount: LiveUsageAccountResolver = () => undefined

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      backoff: FailureBackoff
      history: UsageReadingHistory
      publisher: UsageStatePublisher
      claude: ClaudeUsageAccount
      inactiveClaude: InactiveClaudeUsage
      isStopped: () => boolean
    }
  ) {}

  bind(home: string, accountId: string): ((event: ClaudeStatusLineRateLimits) => void) | undefined {
    const { gate, publisher, isStopped } = this.deps
    const launched = this.resolveAccount('claude', home)
    if (!launched?.account.accountId) {
      return undefined
    }
    return (event) => {
      if (!publisher.deltasEnabled() || isStopped() || !gate.isEnabled('claude')) {
        return
      }
      const current = this.resolveAccount('claude', home)
      if (
        current?.account.accountId === launched.account.accountId &&
        current.credentialRevision === launched.credentialRevision &&
        current.account.accountId === accountId
      ) {
        this.ingest(event, current)
      }
    }
  }

  ingest(event: ClaudeStatusLineRateLimits, slot?: LiveUsageAccount): void {
    const { claude, isStopped, gate, inactiveClaude, readings } = this.deps
    const configDir = normalizeClaudeConfigDir(event.configDir)
    const snapshot = slot
      ? {
          configDir,
          home: event.configDir ?? undefined,
          provenance: `profile:${slot.account.accountId}`,
          readingAccount: slot.account
        }
      : claude.login
    // Raw status-line receipts carry no launch revision and stay scoped to the selected home.
    if (
      !snapshot ||
      isStopped() ||
      configDir !== snapshot.configDir ||
      !gate.isEnabled('claude') ||
      (slot?.selectedOnHost && claude.target.runtime !== 'host')
    ) {
      return
    }
    const cacheId = slot && !slot.selectedOnHost ? slot.account.accountId : null
    const cached = cacheId ? inactiveClaude.cache.get(cacheId) : readings.current.claude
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
      slot && configDir
        ? (liveUsageHomeKey(configDir) ?? configDir)
        : JSON.stringify([snapshot.provenance, configDir])
    // Pair paneKey with sessionId so a conversation resumed in two panes cannot interleave into a fake reset.
    const reporterKey = event.sessionId
      ? event.paneKey
        ? JSON.stringify([event.paneKey, event.sessionId])
        : event.sessionId
      : null
    const sessionReports = this.claudeSessionReports
    const checkedAt = slot ? undefined : claude.login?.checkedAt
    const startedAt = !slot && event.durationMs !== undefined ? now - event.durationMs : undefined
    const newSession = startedAt !== undefined && previous && startedAt > previous.updatedAt
    const oldSession = checkedAt !== undefined && startedAt !== undefined && startedAt < checkedAt
    const turnEnd = event.turnEndedAt
    const keepIfNewer = (
      kind: ClaudeLiveUsageWindowKind,
      incoming: RateLimitWindow | null,
      current: RateLimitWindow | null | undefined
    ): RateLimitWindow | null => {
      if (!incoming || (incoming.resetsAt !== null && incoming.resetsAt <= now)) {
        return null
      }
      const same = isSameClaudeUsageWindow(current ?? null, incoming)
      const last = sessionReports.lastWindow(reporterKey, reportHome, kind)
      const repeat = isSameClaudeUsageWindow(last, incoming)
      const stale = slot
        ? repeat && sessionReports.isResetWindow(reportHome, kind, incoming, now)
        : turnEnd !== undefined && checkedAt !== undefined
          ? turnEnd < checkedAt || (repeat && current && turnEnd < (liveSince.get(current) ?? 0))
          : repeat || (oldSession && reporterKey && !last && incoming.usedPercent < 100)
      if (current && !same && stale) {
        return null
      }
      const reset = sessionReports.recordReset(reporterKey, reportHome, kind, incoming, now)
      if (
        (isStaleClaudeUsageWindow(current, incoming, now) ||
          (current && incoming.resetsAt === null && incoming.usedPercent < current.usedPercent)) &&
        !(
          (reset || newSession) &&
          isSameClaudeUsageReset(current?.resetsAt ?? null, incoming.resetsAt)
        )
      ) {
        return null
      }
      // A retained window carries its old observation time, so a fresh report replaces it.
      const window = same && current && current.observedAt === undefined ? current : incoming
      if (!liveSince.has(window)) {
        liveSince.set(window, (same && current ? liveSince.get(current) : undefined) ?? now)
      }
      return window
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
    const session = freshSession ?? retain(inherited?.session, inherited?.updatedAt)
    const weekly = freshWeekly ?? retain(inherited?.weekly, inherited?.updatedAt)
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
        claude.liveUsage?.usageMetadata?.authProvenance === snapshot.provenance
          ? withoutResetWindows(claude.liveUsage, now)
          : null
      claude.liveUsage = {
        provider: 'claude',
        session: freshSession ?? retain(priorLive?.session, priorLive?.updatedAt),
        weekly: freshWeekly ?? retain(priorLive?.weekly, priorLive?.updatedAt),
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
      claude.rememberReadingSource(claude.target, snapshot.home, snapshot.provenance)
    }
    if (
      previous?.status === 'ok' &&
      previous.usageMetadata?.source === 'live-session' &&
      (cacheId || now - previous.updatedAt < LIVE_CLAUDE_INGEST_DEDUPE_MS) &&
      !replacesRetained(previous, freshSession, freshWeekly) &&
      isSameClaudeUsageWindow(previous.session, session) &&
      isSameClaudeUsageWindow(previous.weekly, weekly)
    ) {
      return
    }
    const fableWeekly = sameLogin ? retain(inherited.fableWeekly, inherited.updatedAt) : null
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
    this.apply(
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
      cacheId,
      !slot
    )
  }

  private apply(
    rateLimits: ProviderRateLimits,
    accountId: string | null,
    includeLegacyStream: boolean
  ): void {
    const { inactiveClaude, readings, backoff, history, publisher } = this.deps
    let isFetching = false
    if (accountId !== null) {
      inactiveClaude.cache.set(accountId, rateLimits)
      isFetching = inactiveClaude.fetching.has(accountId)
    } else {
      backoff.streaks.claude = 0
      readings.replace('claude', rateLimits)
    }
    history.record(rateLimits, accountId)
    publisher.publishAccountUsage(
      { provider: 'claude', accountId, rateLimits, isFetching },
      includeLegacyStream
    )
  }
}
