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
  isSameClaudeUsageWindow,
  mapClaudeUsageWindow
} from '../providers/claude/claude-usage-window'
import type { ActiveReadings } from './active-readings'
import type { ClaudeUsageAccount } from './claude-usage-account'
import type { FailureBackoff } from './failure-backoff'
import type { InactiveClaudeUsage } from './inactive-claude-usage'
import type { ProviderUsageGate } from './provider-usage-gate'
import { liveClaudeResetGrants } from './live-claude-reset-grants'
import { admitClaudeLiveWindow, type ClaudeStatusLineReport } from './live-claude-window-admission'
import { replacesRetained, retainObservedWindow as retain } from './service-live-merge'
import { withoutResetWindows } from './service-result-policy'
import { LIVE_CLAUDE_INGEST_DEDUPE_MS, normalizeClaudeConfigDir } from './service-types'
import type { UsageReadingHistory } from './usage-reading-history'
import type { UsageStatePublisher } from './usage-state-publisher'

type LiveUsageAccount = NonNullable<ReturnType<LiveUsageAccountResolver>>

type ReportedClaudeLogin = Pick<
  NonNullable<ClaudeUsageAccount['login']>,
  'configDir' | 'home' | 'provenance' | 'readingAccount'
>

function isReadingOf(
  reading: ProviderRateLimits | null | undefined,
  account: LiveUsageAccount['account']
): boolean {
  const metadata = reading?.usageMetadata
  return isSameUsageSlot(metadata?.readingAccount ?? metadata?.attemptedAccount, account)
}

/** Pairs paneKey with sessionId so a conversation resumed in two panes cannot interleave into a fake reset. */
function statusLineReporterKey({ paneKey, sessionId }: ClaudeStatusLineRateLimits): string | null {
  if (!sessionId) {
    return null
  }
  return paneKey ? JSON.stringify([paneKey, sessionId]) : sessionId
}

function describeReport(
  event: ClaudeStatusLineRateLimits,
  { configDir, provenance }: ReportedClaudeLogin,
  slot: LiveUsageAccount | undefined,
  checkedAt: number | undefined,
  now: number
): ClaudeStatusLineReport {
  const reporter = {
    reporterKey: statusLineReporterKey(event),
    now,
    turnEndedAt: event.turnEndedAt
  }
  if (slot) {
    return {
      ...reporter,
      home: configDir
        ? (liveUsageHomeKey(configDir) ?? configDir)
        : JSON.stringify([provenance, configDir]),
      boundToAccount: true,
      checkedAt: undefined,
      sessionStartedAt: undefined
    }
  }
  return {
    ...reporter,
    home: JSON.stringify([provenance, configDir]),
    boundToAccount: false,
    checkedAt,
    sessionStartedAt: event.durationMs === undefined ? undefined : now - event.durationMs
  }
}

/** Statusline posts carry no plan, Fable scope or credits; keep the ones read for this same login, with its account. */
function liveClaudeReading(
  windows: Pick<ProviderRateLimits, 'session' | 'weekly'>,
  login: ReportedClaudeLogin,
  previous: ProviderRateLimits | null,
  inherited: ProviderRateLimits | null,
  now: number
): ProviderRateLimits {
  const kept = inherited?.usageMetadata?.authProvenance === login.provenance ? inherited : undefined
  const readingAccount = login.readingAccount ?? kept?.usageMetadata?.readingAccount
  const fableWeekly = kept ? retain(kept.fableWeekly, kept.updatedAt) : null
  return {
    provider: 'claude',
    ...windows,
    fableWeekly,
    extraUsage: kept?.extraUsage ?? null,
    ...(kept?.planType ? { planType: kept.planType } : {}),
    ...(kept?.claudeResetGrants
      ? {
          claudeResetGrants: liveClaudeResetGrants(
            kept.claudeResetGrants,
            { ...windows, fableWeekly },
            previous
          )
        }
      : {}),
    ...(kept?.rateLimitResetCredits ? { rateLimitResetCredits: kept.rateLimitResetCredits } : {}),
    updatedAt: now,
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'live-session',
      lastSuccessfulSource: 'live-session',
      credentialSource: previous?.usageMetadata?.credentialSource,
      retryAtMs: previous?.usageMetadata?.retryAtMs,
      authProvenance: login.provenance,
      ...(readingAccount ? { readingAccount } : {})
    }
  }
}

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
    const { claude, inactiveClaude, readings } = this.deps
    const login = this.reportedLogin(event, slot)
    if (!login) {
      return
    }
    const cacheId = slot && !slot.selectedOnHost ? slot.account.accountId : null
    const cached = cacheId ? inactiveClaude.cache.get(cacheId) : readings.current.claude
    const previous = (!slot || isReadingOf(cached, slot.account) ? cached : null) ?? null
    const now = Date.now()
    const report = describeReport(event, login, slot, claude.login?.checkedAt, now)
    const incoming = {
      session: mapClaudeUsageWindow(event.fiveHour ?? undefined, 300),
      weekly: mapClaudeUsageWindow(event.sevenDay ?? undefined, 10080)
    }
    const admit = (kind: ClaudeLiveUsageWindowKind) =>
      admitClaudeLiveWindow(
        this.claudeSessionReports,
        report,
        kind,
        incoming[kind],
        previous && { window: previous[kind], updatedAt: previous.updatedAt }
      )
    const fresh = { session: admit('session'), weekly: admit('weekly') }
    if (report.reporterKey !== null) {
      this.claudeSessionReports.remember(report.reporterKey, report.home, incoming, now)
    }
    if (!fresh.session && !fresh.weekly) {
      return
    }
    // Kept snapshots can outlive a reset; never relabel a past-reset window as live.
    const inherited = previous ? withoutResetWindows(previous, now) : null
    // Partial statusline payloads leave unreported windows unchanged.
    const session = fresh.session ?? retain(inherited?.session, inherited?.updatedAt)
    const weekly = fresh.weekly ?? retain(inherited?.weekly, inherited?.updatedAt)
    const repeatsPrevious =
      isSameClaudeUsageWindow(previous?.session ?? null, session) &&
      isSameClaudeUsageWindow(previous?.weekly ?? null, weekly)
    // Stale posts that repeat the surviving window must not refresh live-feed age.
    const droppedStale = (incoming.session && !fresh.session) || (incoming.weekly && !fresh.weekly)
    if (droppedStale && repeatsPrevious) {
      return
    }
    if (cacheId === null) {
      this.rememberLiveUsage(login, fresh, now)
    }
    if (
      repeatsPrevious &&
      previous?.status === 'ok' &&
      !replacesRetained(previous, fresh.session, fresh.weekly) &&
      previous.usageMetadata?.source === 'live-session' &&
      (cacheId || now - previous.updatedAt < LIVE_CLAUDE_INGEST_DEDUPE_MS)
    ) {
      return
    }
    this.apply(
      liveClaudeReading({ session, weekly }, login, previous, inherited, now),
      cacheId,
      !slot
    )
  }

  /** The login a post speaks for, or null when it may not update usage now. */
  private reportedLogin(
    event: ClaudeStatusLineRateLimits,
    slot: LiveUsageAccount | undefined
  ): ReportedClaudeLogin | null {
    const { claude, isStopped, gate } = this.deps
    const configDir = normalizeClaudeConfigDir(event.configDir)
    const login = slot
      ? {
          configDir,
          home: event.configDir ?? undefined,
          provenance: `profile:${slot.account.accountId}`,
          readingAccount: slot.account
        }
      : claude.login
    // Raw status-line receipts carry no launch revision and stay scoped to the selected home.
    if (
      !login ||
      isStopped() ||
      configDir !== login.configDir ||
      !gate.isEnabled('claude') ||
      (slot?.selectedOnHost && claude.target.runtime !== 'host')
    ) {
      return null
    }
    return login
  }

  private rememberLiveUsage(
    login: ReportedClaudeLogin,
    fresh: Record<ClaudeLiveUsageWindowKind, RateLimitWindow | null>,
    now: number
  ): void {
    const { claude } = this.deps
    const prior =
      claude.liveUsage?.usageMetadata?.authProvenance === login.provenance
        ? withoutResetWindows(claude.liveUsage, now)
        : null
    claude.liveUsage = {
      provider: 'claude',
      session: fresh.session ?? retain(prior?.session, prior?.updatedAt),
      weekly: fresh.weekly ?? retain(prior?.weekly, prior?.updatedAt),
      updatedAt: now,
      error: null,
      status: 'ok',
      usageMetadata: {
        source: 'live-session',
        lastSuccessfulSource: 'live-session',
        authProvenance: login.provenance,
        ...(login.readingAccount ? { readingAccount: login.readingAccount } : {})
      }
    }
    claude.rememberReadingSource(claude.target, login.home, login.provenance)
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
