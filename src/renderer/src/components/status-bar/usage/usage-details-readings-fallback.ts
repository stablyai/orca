import type { Translate } from '@/i18n/use-translate'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { isCodexUsageSignInRequired } from '../../../../../shared/agent-accounts/codex/codex-auth-errors'
import { hostSystemDefaultUsageId } from '../../../../../shared/agent-accounts/host-system-default-usage'
import { getOptionalEmailAccountPrimaryLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import {
  normalizeUsageReadingAccountKey,
  parseUsageReadingSeriesKey,
  sanitizeUsageReadingKeySegment,
  type UsageReadingsSnapshot
} from '../../../../../shared/agent-usage/rate-limits/usage-readings-types'
import { isClaudeAccountNotChecked } from '../accounts/AccountUsageGauge'
import { claudeRowUsageId } from '../accounts/status-bar-runtime-targets'
import { isOwnerNotSetUpPlaceholder } from './owner-usage-rate-limits'
import { hasReadableWindows, withFallbackReason } from './usage-details-fallback-reason'
import type { OwnerUsageRateLimits } from './use-owner-usage-rate-limits'
import { formatPlanLabel } from './usage-roster-formatting'
import {
  buildAccountRowFromLimits,
  buildSingleProviderAccountRow,
  buildUsageDetailsSection,
  sortUsageDetailsSections,
  type UsageDetailsAgentSection
} from './usage-details-model'

export function hasUsageDetailsChart(section: UsageDetailsAgentSection): boolean {
  return section.provider !== 'deepseek' && !section.balanceLabel
}

/**
 * Rebuild the last known ProviderRateLimits for an account from the persisted readings store
 * so Usage details renders immediately without flashing "Not checked" on cold open.
 */
export function hydrateLimitsFromReadings(
  provider: ProviderRateLimits['provider'],
  accountId: string | null | undefined,
  hostId: string,
  readings: UsageReadingsSnapshot | null,
  nowMs: number
): ProviderRateLimits | null {
  if (!readings) {
    return null
  }
  const targetHost = sanitizeUsageReadingKeySegment(hostId)
  const targetProvider = sanitizeUsageReadingKeySegment(provider)
  const targetAccount = sanitizeUsageReadingKeySegment(
    normalizeUsageReadingAccountKey(accountId === 'system' ? null : accountId)
  )

  let session: RateLimitWindow | null = null
  let weekly: RateLimitWindow | null = null
  let fableWeekly: RateLimitWindow | null = null
  let monthly: RateLimitWindow | null = null
  const buckets: RateLimitBucket[] = []
  let latestSec = 0

  for (const [key, entry] of Object.entries(readings.series)) {
    const parsed = parseUsageReadingSeriesKey(key)
    if (
      !parsed ||
      parsed.hostId !== targetHost ||
      parsed.provider !== targetProvider ||
      parsed.accountKey !== targetAccount
    ) {
      continue
    }
    const last = entry.points.at(-1)
    if (!last) {
      continue
    }
    const [tSec, usedPercent, resetsAtSec] = last
    // A window that has already reset no longer describes the account's usage.
    if (resetsAtSec !== null && resetsAtSec * 1000 <= nowMs) {
      continue
    }
    if (tSec > latestSec) {
      latestSec = tSec
    }
    const win: RateLimitWindow = {
      usedPercent,
      windowMinutes: entry.windowMinutes,
      resetsAt: resetsAtSec !== null ? resetsAtSec * 1000 : null,
      resetDescription: null
    }
    if (parsed.windowKey === 'session') {
      session = win
    } else if (parsed.windowKey === 'weekly') {
      weekly = win
    } else if (parsed.windowKey === 'fableWeekly') {
      fableWeekly = win
    } else if (parsed.windowKey === 'monthly') {
      monthly = win
    } else {
      buckets.push({ ...win, name: parsed.windowKey })
    }
  }

  if (latestSec === 0) {
    return null
  }
  return {
    provider,
    status: 'ok',
    session,
    weekly,
    ...(fableWeekly ? { fableWeekly } : {}),
    ...(monthly ? { monthly } : {}),
    ...(buckets.length > 0 ? { buckets } : {}),
    updatedAt: latestSec * 1000,
    error: null
  }
}

type CodexGroupTarget = {
  id: string | null
  name: string
  detail?: string | null
  active: boolean
  runtimeTarget: Parameters<typeof hostSystemDefaultUsageId>[1]
}

type ClaudeGroupTarget = Parameters<typeof claudeRowUsageId>[0]

type InactiveAccountState = {
  accountId: string
  rateLimits: ProviderRateLimits | null
  isFetching: boolean
}

export function buildUsageDetailsSubmenuData(params: {
  providers: readonly ProviderRateLimits[]
  ownerUsage: OwnerUsageRateLimits
  antigravityRoster?: readonly AntigravityAccountUsage[]
  codexInfo: {
    rosterKnown: boolean
    group?: { targets: readonly CodexGroupTarget[] }
    inactiveAccounts: readonly InactiveAccountState[]
  }
  claudeInfo: {
    rosterKnown: boolean
    group?: { targets: readonly ClaudeGroupTarget[] }
    inactiveAccounts: readonly InactiveAccountState[]
  }
  display: UsagePercentageDisplay
  hostId: string
  readings: UsageReadingsSnapshot | null
  now: number
  t: Translate
}): {
  sections: UsageDetailsAgentSection[]
  /** Newest live read with numbers; history-filled rows keep their own "Read … ago" instead. */
  oldestUpdatedAt: number | null
  isUpdating: boolean
} {
  const { providers, ownerUsage, codexInfo, claudeInfo, display, hostId, readings, now, t } = params
  const savedAgLabel = t('accounts.antigravity.saved', 'Saved Google account')
  const built: UsageDetailsAgentSection[] = []
  let anyUpdating = false
  let newestLiveAt = 0
  const noteLive = (live: ProviderRateLimits | null): void => {
    if (live && (hasReadableWindows(live) || live.prepaidBalance?.entries.length)) {
      newestLiveAt = Math.max(newestLiveAt, live.updatedAt)
    }
  }
  const fallback = (
    p: ProviderRateLimits['provider'],
    acctId: string | null | undefined,
    skip: boolean
  ) => (skip ? null : hydrateLimitsFromReadings(p, acctId, hostId, readings, now))

  for (const provider of providers) {
    if (isOwnerNotSetUpPlaceholder(provider)) {
      continue
    }
    if (provider.provider === 'codex' && codexInfo.rosterKnown && codexInfo.group?.targets.length) {
      const rows = codexInfo.group.targets.map((target) => {
        const uid = target.id ?? hostSystemDefaultUsageId('codex', target.runtimeTarget)
        const inactive = uid
          ? codexInfo.inactiveAccounts.find((a) => a.accountId === uid)
          : undefined
        const liveLimits = target.active ? provider : (inactive?.rateLimits ?? null)
        const signedOut = target.active
          ? provider.status === 'error' && isCodexUsageSignInRequired(provider)
          : Boolean(liveLimits?.status === 'error' && isCodexUsageSignInRequired(liveLimits))
        noteLive(liveLimits)
        const limits = hasReadableWindows(liveLimits)
          ? liveLimits
          : (fallback('codex', uid ?? 'system', signedOut) ?? liveLimits)
        const rawFetching = target.active
          ? provider.status === 'fetching'
          : Boolean(inactive?.isFetching)
        if (rawFetching) {
          anyUpdating = true
        }
        const row = buildAccountRowFromLimits({
          id: target.id ?? 'system',
          label: target.name,
          sub: formatPlanLabel(limits?.planType, 'codex') ?? target.detail ?? null,
          active: target.active,
          limits,
          isFetching: rawFetching && !hasReadableWindows(limits),
          signedOut,
          now,
          t
        })
        return withFallbackReason(row, liveLimits, limits, rawFetching, t)
      })
      built.push(buildUsageDetailsSection(provider, rows, display, now))
      continue
    }
    if (
      provider.provider === 'claude' &&
      claudeInfo.rosterKnown &&
      claudeInfo.group?.targets.length
    ) {
      const rows = claudeInfo.group.targets.map((target) => {
        const claudeUsageId = claudeRowUsageId(target)
        const inactive = claudeInfo.inactiveAccounts.find((a) => a.accountId === claudeUsageId)
        const signedOut = Boolean(target.needsSignIn && !target.usableAccountId)
        const liveLimits =
          target.active && !target.needsSignIn ? provider : (inactive?.rateLimits ?? null)
        noteLive(liveLimits)
        const limits = hasReadableWindows(liveLimits)
          ? liveLimits
          : (fallback('claude', claudeUsageId, signedOut) ?? liveLimits)
        const rawFetching =
          target.active && !target.needsSignIn
            ? provider.status === 'fetching'
            : Boolean(inactive?.isFetching)
        if (rawFetching) {
          anyUpdating = true
        }
        const isFetching = rawFetching && !hasReadableWindows(limits)
        const row = buildAccountRowFromLimits({
          id: target.id ?? 'system',
          label: target.label,
          sub: formatPlanLabel(limits?.planType, 'claude') ?? target.detail ?? target.hint ?? null,
          active: target.active,
          limits,
          isFetching,
          signedOut,
          notChecked: !signedOut && !isFetching && isClaudeAccountNotChecked(limits),
          now,
          t
        })
        const reasoned = withFallbackReason(row, liveLimits, limits, rawFetching, t)
        return claudeUsageId && claudeUsageId !== row.id
          ? { ...reasoned, readingsAccountId: claudeUsageId }
          : reasoned
      })
      built.push(buildUsageDetailsSection(provider, rows, display, now))
      continue
    }
    if (provider.provider === 'antigravity' && !provider.usageMetadata?.unverifiableOwner) {
      const stream = ownerUsage.rateLimits.antigravityAccounts
      const accounts = stream?.length ? stream : params.antigravityRoster
      if (accounts?.length) {
        const liveId = provider.usageMetadata?.account?.id ?? null
        const rows = accounts.map((account) => {
          const active = stream?.length ? account.active : liveId === account.accountId
          const showsLive = active && (liveId === null || liveId === account.accountId)
          const liveLimits = showsLive ? provider : account.rateLimits
          noteLive(liveLimits)
          const limits = hasReadableWindows(liveLimits)
            ? liveLimits
            : (fallback('antigravity', account.accountId, false) ?? liveLimits)
          const rawFetching = showsLive && provider.status === 'fetching'
          if (rawFetching) {
            anyUpdating = true
          }
          const isFetching = rawFetching && !hasReadableWindows(limits)
          const label = getOptionalEmailAccountPrimaryLabel(account, savedAgLabel)
          const row = buildAccountRowFromLimits({
            id: account.accountId,
            label,
            sub: account.email && label !== account.email ? account.email : null,
            active,
            limits,
            isFetching,
            notChecked: !isFetching && !limits,
            now,
            t
          })
          return withFallbackReason(row, liveLimits, limits, rawFetching, t)
        })
        built.push(buildUsageDetailsSection(provider, rows, display, now))
        continue
      }
    }
    if (provider.status === 'fetching') {
      anyUpdating = true
    }
    noteLive(provider)
    built.push(
      buildUsageDetailsSection(
        provider,
        [buildSingleProviderAccountRow(provider, now, t)],
        display,
        now
      )
    )
  }
  return {
    sections: sortUsageDetailsSections(built),
    oldestUpdatedAt: newestLiveAt > 0 ? newestLiveAt : null,
    isUpdating: anyUpdating
  }
}
