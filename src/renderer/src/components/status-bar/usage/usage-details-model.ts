import type { Translate } from '@/i18n/use-translate'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  extractUsageReadingWindows,
  resolveUsageReadingAccountKey
} from '#shared/agent-usage/rate-limits/usage-readings-types'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import { getProviderDisplayName } from '#shared/agent-usage/display/usage-provider-windows'
import { usageAfterReset } from '#shared/agent-usage/display/usage-after-reset'
import { formatPrepaidBalanceEntry } from '#shared/agent-usage/display/prepaid-balance-format'
import {
  computeAccountWindowPool,
  isReadingStale,
  type AccountPoolMember,
  type AccountWindowPool
} from '#shared/agent-usage/display/weekly-account-pool'
import {
  estimateWindowRunOut,
  type UsageRunOutEstimate
} from '#shared/agent-usage/display/usage-run-out'
import { formatPlanLabel } from '@/lib/provider-accounts/usage-roster-formatting'
import { getUsageRosterRowState, isConfirmedSignedOut } from './usage-roster-row-state'
import { usedSections } from './usage-headline-sections'
import { isClaudeAccountNotChecked } from './../accounts/AccountUsageGauge'
import { validResetAt } from './usage-reset-caption'

const SIX_DAYS_MS = 6 * 24 * 60 * 60 * 1000

// Readings are immutable snapshots, so clock ticks and re-renders reuse one extraction per reading.
const readingKeysByLimits = new WeakMap<ProviderRateLimits, Map<RateLimitWindow, string>>()

function readingWindowKeys(limits: ProviderRateLimits): Map<RateLimitWindow, string> {
  let keys = readingKeysByLimits.get(limits)
  if (!keys) {
    keys = new Map(extractUsageReadingWindows(limits).map((e) => [e.window, e.windowKey]))
    readingKeysByLimits.set(limits, keys)
  }
  return keys
}

export type UsageDetailsAccountWindow = {
  key: string
  updatedAt?: number
  readingWindowKey: string
  label: string
  usedPercent: number
  windowMinutes: number
  resetsAt: number | null
}

export type DashboardLimits = ProviderRateLimits & {
  recordedAt?: Map<string, number>
  lastPeriod?: { usedPercent: number; updatedAt: number }
}

export type UsageDetailsAccountRow = {
  id: string
  readingsAccountId?: string | null
  lastPeriod?: DashboardLimits['lastPeriod']
  unavailable?: boolean
  label: string
  sub: string | null
  active: boolean
  paused?: boolean
  status: 'ok' | 'loading' | 'failed' | 'signedOut' | 'notChecked'
  errorMessage?: string | null
  /** Why the live read failed while saved history fills the row. */
  staleReason?: string | null
  updatedAt: number
  stale: boolean
  windows: UsageDetailsAccountWindow[]
}

export type UsageDetailsWindowPool = {
  key: string
  readingWindowKey: string
  label: string
  windowMinutes: number
  pool: AccountWindowPool | null
  estimate: UsageRunOutEstimate
  totalAccounts: number
}

export type UsageDetailsAgentSection = {
  provider: ProviderRateLimits['provider']
  name: string
  /** Set while its machine has yet to answer: whether a chart or one line will stand here. */
  waiting?: 'chart' | 'line'
  balanceLabel: string | null
  accounts: UsageDetailsAccountRow[]
  pools: UsageDetailsWindowPool[]
  /** The tightest window by live numbers alone; null while there are none. */
  liveWindowKey?: string | null
  anyLoading: boolean
  tightestRemaining: number
  oldestUpdatedAt: number | null
}

/** Build one account row from a provider reading and its status flags. */
export function buildAccountRowFromLimits(options: {
  id: string
  label: string
  sub: string | null
  active: boolean
  limits: DashboardLimits | null
  isFetching: boolean
  signedOut?: boolean
  notChecked?: boolean
  now: number
  t?: Translate
}): UsageDetailsAccountRow {
  const { id, label, sub, active, isFetching, now, t } = options
  const limits = options.limits && usageAfterReset(options.limits, now)
  const sections = limits ? usedSections(limits, t) : []
  const readingKeys = limits ? readingWindowKeys(limits) : null
  const seenLabels = new Map<string, number>()
  const windows: UsageDetailsAccountWindow[] = sections.map((section) => {
    const occurrence = seenLabels.get(section.label) ?? 0
    seenLabels.set(section.label, occurrence + 1)
    const readingWindowKey = readingKeys?.get(section.window) ?? section.label
    return {
      key: occurrence === 0 ? section.label : `${section.label}#${occurrence}`,
      readingWindowKey,
      updatedAt: options.limits?.recordedAt?.get(readingWindowKey),
      label: section.label,
      usedPercent: section.window.usedPercent,
      windowMinutes: section.window.windowMinutes,
      resetsAt: validResetAt(section.window.resetsAt)
    }
  })
  const updatedAt = limits?.updatedAt ?? 0
  const stale = isReadingStale(updatedAt, now)

  if (options.signedOut) {
    return { id, label, sub, active, status: 'signedOut', updatedAt, stale: false, windows: [] }
  }
  if (options.limits?.lastPeriod && !windows.length) {
    return {
      id,
      label,
      sub,
      active,
      status: 'ok',
      updatedAt,
      stale: true,
      windows,
      lastPeriod: options.limits.lastPeriod
    }
  }
  if (isFetching && windows.length === 0) {
    return { id, label, sub, active, status: 'loading', updatedAt, stale: false, windows: [] }
  }
  if (windows.length > 0) {
    return { id, label, sub, active, status: 'ok', updatedAt, stale, windows }
  }
  if (options.notChecked || (limits?.provider === 'claude' && isClaudeAccountNotChecked(limits))) {
    return { id, label, sub, active, status: 'notChecked', updatedAt, stale: false, windows: [] }
  }
  if (limits && isConfirmedSignedOut(limits)) {
    return { id, label, sub, active, status: 'signedOut', updatedAt, stale: false, windows: [] }
  }
  if (limits?.status === 'error') {
    return {
      id,
      label,
      sub,
      active,
      status: 'failed',
      errorMessage: limits.error || getUsageRosterRowState(limits, false, t).statusLabel,
      updatedAt,
      stale: false,
      windows: []
    }
  }
  return { id, label, sub, active, status: 'notChecked', updatedAt, stale: false, windows: [] }
}

/** Build a single-account section for providers without a multi-account roster. */
export function buildSingleProviderAccountRow(
  provider: ProviderRateLimits,
  now: number,
  t?: Translate
): UsageDetailsAccountRow {
  const account = provider.usageMetadata?.account
  // Why: only Antigravity puts an opaque id there; other providers report the signed-in login.
  const who = account?.email || (provider.provider !== 'antigravity' ? account?.id : null) || ''
  const plan = formatPlanLabel(provider.planType, provider.provider)
  const row = buildAccountRowFromLimits({
    id: provider.provider,
    label: who,
    sub: plan,
    active: true,
    limits: provider,
    isFetching: provider.status === 'fetching',
    now,
    t
  })
  // Why: main records single-login readings under the shared account key, not the provider id.
  const slot = provider.usageMetadata?.readingAccount
  return {
    ...row,
    readingsAccountId:
      slot?.runtime === 'wsl' && !slot.accountId ? null : resolveUsageReadingAccountKey(provider)
  }
}

function tightestLiveWindowKey(
  windows: ReadonlyMap<string, { members: readonly (AccountPoolMember & { live: boolean })[] }>,
  display: UsagePercentageDisplay,
  now: number
): string | null {
  let tightest: { key: string; remaining: number } | null = null
  for (const [key, { members }] of windows) {
    const live = members.filter((member) => member.live)
    const pool = computeAccountWindowPool(live, display, now)
    if (pool && (!tightest || pool.pooledRemainingPercent < tightest.remaining)) {
      tightest = { key, remaining: pool.pooledRemainingPercent }
    }
  }
  return tightest?.key ?? null
}

/** Pool windows across an agent's accounts (in row order, active first) and compute run-out. */
export function buildUsageDetailsSection(
  provider: ProviderRateLimits,
  accounts: readonly UsageDetailsAccountRow[],
  display: UsagePercentageDisplay,
  now: number
): UsageDetailsAgentSection {
  const name = getProviderDisplayName(provider.provider)
  const balanceEntry = provider.prepaidBalance?.entries[0] ?? null
  const balanceLabel =
    balanceEntry && usedSections(provider).length === 0
      ? formatPrepaidBalanceEntry(balanceEntry)
      : null

  if (balanceLabel) {
    return {
      provider: provider.provider,
      name,
      balanceLabel,
      accounts: [],
      pools: [],
      anyLoading: false,
      tightestRemaining: 1001,
      oldestUpdatedAt: provider.updatedAt > 0 ? provider.updatedAt : null
    }
  }

  const orderedAccounts = [
    ...accounts.filter((account) => account.active),
    ...accounts.filter((account) => !account.active)
  ]
  const anyLoading = orderedAccounts.some((account) => account.status === 'loading')

  const windowOrder: string[] = []
  const byKey = new Map<
    string,
    {
      readingWindowKey: string
      label: string
      windowMinutes: number
      members: (AccountPoolMember & { live: boolean })[]
    }
  >()
  for (const account of orderedAccounts) {
    if (account.status !== 'ok') {
      continue
    }
    for (const win of account.windows) {
      const key = win.key
      let bucket = byKey.get(key)
      if (!bucket) {
        bucket = {
          readingWindowKey: win.readingWindowKey,
          label: win.label,
          windowMinutes: win.windowMinutes,
          members: []
        }
        byKey.set(key, bucket)
        windowOrder.push(key)
      }
      bucket.members.push({
        id: account.id,
        usedPercent: win.usedPercent,
        windowMinutes: win.windowMinutes,
        resetsAt: win.resetsAt,
        updatedAt: win.updatedAt ?? account.updatedAt,
        // Only a number taken from the stored week carries a time of its own.
        live: win.updatedAt === undefined
      })
    }
  }

  const totalAccounts = orderedAccounts.length
  const pools: UsageDetailsWindowPool[] = windowOrder.map((key) => {
    const entry = byKey.get(key)!
    const pool = computeAccountWindowPool(entry.members, display, now)
    const recent = entry.members.filter(
      ({ updatedAt, resetsAt, windowMinutes }) =>
        updatedAt >= now - 86400000 &&
        (resetsAt === null || (resetsAt > now && updatedAt >= resetsAt - windowMinutes * 60000))
    )
    const forecast =
      recent.length === entry.members.length ? pool : computeAccountWindowPool(recent, display, now)
    const estimate = estimateWindowRunOut({
      memberCount: forecast?.count ?? 0,
      pooledUsedPercent: forecast?.pooledUsedPercent ?? 0,
      windowMinutes: entry.windowMinutes,
      meanElapsedShare: forecast?.meanElapsedShare ?? null,
      soonestResetAt: forecast?.soonestResetAt ?? null,
      now
    })
    return {
      key,
      readingWindowKey: entry.readingWindowKey,
      label: entry.label,
      windowMinutes: entry.windowMinutes,
      pool,
      estimate,
      totalAccounts
    }
  })

  let oldestUpdatedAt: number | null = null
  for (const account of orderedAccounts) {
    if (account.windows.length && account.updatedAt > 0) {
      oldestUpdatedAt =
        oldestUpdatedAt === null ? account.updatedAt : Math.min(oldestUpdatedAt, account.updatedAt)
    }
  }

  const measuredPools = pools.filter((p) => p.pool !== null)
  const tightestRemaining =
    measuredPools.length > 0
      ? Math.min(...measuredPools.map((p) => p.pool!.pooledRemainingPercent))
      : 1000

  return {
    provider: provider.provider,
    name,
    balanceLabel: null,
    accounts: orderedAccounts,
    pools,
    liveWindowKey: tightestLiveWindowKey(byKey, display, now),
    anyLoading,
    tightestRemaining,
    oldestUpdatedAt
  }
}

export function sortUsageDetailsSections(
  sections: readonly UsageDetailsAgentSection[]
): UsageDetailsAgentSection[] {
  return [...sections].sort((a, b) => a.tightestRemaining - b.tightestRemaining)
}

/** Compact local timestamp for run-out and reset lines ("4:05 PM", "Wed 1 PM", "Dec 18"). */
export function formatRunOutTimestamp(
  timestampMs: number,
  now: number,
  intlLocale: string
): string {
  const target = new Date(timestampMs)
  const current = new Date(now)
  const sameDay =
    target.getFullYear() === current.getFullYear() &&
    target.getMonth() === current.getMonth() &&
    target.getDate() === current.getDate()

  const time = new Intl.DateTimeFormat(intlLocale, {
    hour: 'numeric',
    ...(target.getMinutes() !== 0 ? { minute: '2-digit' } : {})
  }).format(target)

  if (sameDay) {
    return time
  }
  if (timestampMs > now && timestampMs - now < SIX_DAYS_MS) {
    const weekday = new Intl.DateTimeFormat(intlLocale, { weekday: 'short' }).format(target)
    return `${weekday} ${time}`
  }
  return new Intl.DateTimeFormat(intlLocale, { month: 'short', day: 'numeric' }).format(target)
}
