import { homedir } from 'node:os'
import { resolveClaudeDefaultHome } from '../../claude-accounts/profiles/claude-profile-paths'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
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
import { admitClaudeLiveWindow, type ClaudeStatusLineReport } from './live-claude-window-admission'
import { withoutResetWindows } from './service-result-policy'
import { LIVE_CLAUDE_INGEST_DEDUPE_MS, normalizeClaudeConfigDir } from './service-types'
import type { UsageReadingHistory } from './usage-reading-history'
import type { UsageStatePublisher } from './usage-state-publisher'
import type { UsageWindow } from './usage-window'

type LiveUsageAccount = NonNullable<ReturnType<LiveUsageAccountResolver>>
type StoredWindows = Awaited<ReturnType<UsageReadingHistory['latestClaudeWindows']>>

/** A report whose login was read from its own folder, with the last numbers stored for it. */
type ProvenTerminal = { stored: StoredWindows }

const inactiveUsageId = ({ account, selectedOnHost }: LiveUsageAccount): string | null =>
  selectedOnHost ? null : (account.accountId ?? HOST_SYSTEM_DEFAULT_USAGE_IDS.claude)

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
  boundToAccount: boolean,
  checkedAt: number | undefined,
  now: number
): ClaudeStatusLineReport {
  const reporter = {
    reporterKey: statusLineReporterKey(event),
    now,
    turnEndedAt: event.turnEndedAt
  }
  if (boundToAccount) {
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
  return {
    provider: 'claude',
    ...windows,
    fableWeekly: kept?.fableWeekly ?? null,
    extraUsage: kept?.extraUsage ?? null,
    ...(kept?.planType ? { planType: kept.planType } : {}),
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
  /** Whether a folder still holds that slot's login, asked of the disk and never of the provider. */
  holdsLogin: (accountId: string | null, sessionStartedAt: number | undefined) => Promise<boolean> =
    async () => false
  private proofs = Promise.resolve()

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      backoff: FailureBackoff
      history: UsageReadingHistory
      publisher: UsageStatePublisher
      claude: ClaudeUsageAccount
      inactiveClaude: InactiveClaudeUsage
      window: UsageWindow
      isStopped: () => boolean
    }
  ) {}

  bind(
    home: string,
    /** Null for System default. */
    accountId: string | null
  ): ((event: ClaudeStatusLineRateLimits) => void) | undefined {
    const { gate, publisher, isStopped } = this.deps
    const launched = this.resolveAccount('claude', home)
    if (!launched || launched.account.accountId !== accountId) {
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

  /** A terminal's report names only its folder, so the folder must still hold a known login. */
  ingestTerminal(event: ClaudeStatusLineRateLimits): void {
    const { claude, gate, window } = this.deps
    const slot = this.resolveAccount(
      'claude',
      event.configDir ?? resolveClaudeDefaultHome(homedir())
    )
    // Only while somebody looks do usage reads keep the selected login current.
    const isRead =
      claude.login?.configDir === normalizeClaudeConfigDir(event.configDir) &&
      (window.current !== null || gate.viewers > 0)
    if (!slot || isRead) {
      this.ingest(event)
      return
    }
    // One after the other, so an earlier report never lands on a later one.
    this.proofs = this.proofs.then(() =>
      this.ingestProven(event, slot).catch((error: unknown) =>
        console.warn('[rate-limits] Failed to read the login behind a Claude report:', error)
      )
    )
  }

  private async ingestProven(
    event: ClaudeStatusLineRateLimits,
    slot: LiveUsageAccount
  ): Promise<void> {
    const { accountId } = slot.account
    const startedAt = event.durationMs === undefined ? undefined : Date.now() - event.durationMs
    if (!(await this.holdsLogin(accountId, startedAt))) {
      return
    }
    const stored = await this.deps.history.latestClaudeWindows(accountId)
    const current = this.resolveAccount(
      'claude',
      event.configDir ?? resolveClaudeDefaultHome(homedir())
    )
    if (
      current?.account.accountId === accountId &&
      current.credentialRevision === slot.credentialRevision
    ) {
      this.ingest(event, current, { stored })
    }
  }

  ingest(
    event: ClaudeStatusLineRateLimits,
    slot?: LiveUsageAccount,
    /** Set for a terminal; without it a slot means the launch itself named the account. */
    terminal?: ProvenTerminal
  ): void {
    const { claude, inactiveClaude, readings } = this.deps
    const login = this.reportedLogin(event, slot)
    if (!login) {
      return
    }
    const cacheId = slot ? inactiveUsageId(slot) : null
    const cached = cacheId ? inactiveClaude.cache.get(cacheId) : readings.current.claude
    const previous = (!slot || isReadingOf(cached, slot.account) ? cached : null) ?? null
    const now = Date.now()
    const report = describeReport(
      event,
      login,
      slot !== undefined && !terminal,
      terminal ? undefined : claude.login?.checkedAt,
      now
    )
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
        // After a restart the stored numbers show whether an idle session repeats an old one.
        previous
          ? { window: previous[kind], updatedAt: previous.updatedAt }
          : (terminal?.stored[kind] ?? null)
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
    const session = fresh.session ?? inherited?.session ?? null
    const weekly = fresh.weekly ?? inherited?.weekly ?? null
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
      previous.usageMetadata?.source === 'live-session' &&
      now - previous.updatedAt < LIVE_CLAUDE_INGEST_DEDUPE_MS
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
          provenance: slot.account.accountId ? `profile:${slot.account.accountId}` : 'system',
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
      session: fresh.session ?? prior?.session ?? null,
      weekly: fresh.weekly ?? prior?.weekly ?? null,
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
