import type { Translate } from '@/i18n/use-translate'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import { isCodexUsageSignInRequired } from '#shared/agent-accounts/codex/codex-auth-errors'
import { hostSystemDefaultUsageId } from '#shared/agent-accounts/host-system-default-usage'
import { getOptionalEmailAccountPrimaryLabel } from '#shared/agent-accounts/managed-account-display-names'
import type { UsageReadingsSnapshot } from '#shared/agent-usage/rate-limits/usage-readings-types'
import { isClaudeAccountNotChecked } from '../accounts/AccountUsageGauge'
import { claudeRowUsageId } from '../accounts/status-bar-runtime-targets'
import { isOwnerNotSetUpPlaceholder } from './owner-usage-rate-limits'
import {
  datedLastSeen,
  hasReadableWindows,
  hydrateLimitsFromReadings,
  liveBucketsById,
  withFallbackReason,
  withLiveBucketNames
} from './usage-details-history-fill'
import type { OwnerUsageRateLimits } from './use-owner-usage-rate-limits'
import { formatPlanLabel } from '@/lib/provider-accounts/usage-roster-formatting'
import {
  buildAccountRowFromLimits,
  buildSingleProviderAccountRow,
  buildUsageDetailsSection,
  sortUsageDetailsSections,
  type UsageDetailsAgentSection
} from './usage-details-model'

export function hasUsageDetailsChart(section: UsageDetailsAgentSection): boolean {
  return section.waiting
    ? section.waiting === 'chart'
    : section.provider !== 'deepseek' && !section.balanceLabel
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
  /** The stored readings are on their way, so an account without a live one may still have one. */
  readingsPending?: boolean
  now: number
  t: Translate
}): {
  sections: UsageDetailsAgentSection[]
  /** Newest live read with numbers; history-filled rows keep their own "Read … ago" instead. */
  lastUpdatedAt: number | null
  isUpdating: boolean
} {
  const { providers, ownerUsage, codexInfo, claudeInfo, display, hostId, readings, now, t } = params
  const readingsPending = params.readingsPending === true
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
    skip: boolean,
    /** What the machine last sent for this account; the stored week was read when this opened. */
    sent?: ProviderRateLimits | null
  ) => {
    const stored = skip ? null : hydrateLimitsFromReadings(p, acctId, hostId, readings, now)
    const seen = skip ? null : datedLastSeen(sent, now)
    return seen && seen.updatedAt >= (stored?.updatedAt ?? 0) ? seen : stored
  }
  const lastSent = (
    active: boolean,
    provider: 'claude' | 'codex',
    id: string | null | undefined
  ): ProviderRateLimits | null | undefined => {
    if (!ownerUsage.remoteUnreachable) {
      return undefined
    }
    if (active) {
      return ownerUsage.accounts?.rateLimits?.[provider]
    }
    const { inactiveClaudeAccounts, inactiveCodexAccounts } = ownerUsage.rateLimits
    const others = provider === 'claude' ? inactiveClaudeAccounts : inactiveCodexAccounts
    return others.find((account) => account.accountId === id)?.rateLimits
  }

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
          : (fallback('codex', uid, signedOut || !uid, lastSent(target.active, 'codex', uid)) ??
            liveLimits)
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
          isFetching: (rawFetching || readingsPending) && !hasReadableWindows(limits),
          signedOut,
          now,
          t
        })
        const result = withFallbackReason(row, liveLimits, limits, rawFetching, t)
        return uid ? result : { ...result, readingsAccountId: null }
      })
      built.push(buildUsageDetailsSection(provider, rows, display, now))
      continue
    }
    if (
      provider.provider === 'claude' &&
      claudeInfo.rosterKnown &&
      claudeInfo.group?.targets.length
    ) {
      const held = [provider, ...claudeInfo.inactiveAccounts.map((a) => a.rateLimits)].some(
        (limits) =>
          limits?.usageMetadata?.failureKind === 'rate-limited' &&
          (limits.usageMetadata.retryAtMs ?? Infinity) > now
      )
      const rows = claudeInfo.group.targets.map((target) => {
        const wslDefault = !target.id && target.runtimeTarget.runtime === 'wsl'
        const claudeUsageId = claudeRowUsageId(target)
        const inactive = claudeInfo.inactiveAccounts.find((a) => a.accountId === claudeUsageId)
        const signedOut = Boolean(target.needsSignIn && !target.usableAccountId)
        const liveLimits =
          target.active && !target.needsSignIn ? provider : (inactive?.rateLimits ?? null)
        noteLive(liveLimits)
        const limits = hasReadableWindows(liveLimits)
          ? liveLimits
          : (fallback(
              'claude',
              claudeUsageId,
              signedOut || wslDefault,
              lastSent(target.active, 'claude', claudeUsageId)
            ) ?? liveLimits)
        const rawFetching =
          target.active && !target.needsSignIn
            ? provider.status === 'fetching'
            : Boolean(inactive?.isFetching)
        if (rawFetching) {
          anyUpdating = true
        }
        const isFetching = (rawFetching || readingsPending) && !hasReadableWindows(limits)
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
        if (
          held &&
          (reasoned.status === 'notChecked' ||
            (liveLimits?.usageMetadata?.failureKind === 'rate-limited' &&
              reasoned.status === 'failed'))
        ) {
          reasoned.status = 'failed'
          reasoned.unavailable = true
        }
        if (wslDefault) {
          return { ...reasoned, readingsAccountId: null }
        }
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
        const liveBuckets = liveBucketsById([provider, ...accounts.map((a) => a.rateLimits)])
        const rows = accounts.map((account) => {
          const active = stream?.length ? account.active : liveId === account.accountId
          const showsLive = active && (liveId === null || liveId === account.accountId)
          const liveLimits = showsLive ? provider : account.rateLimits
          noteLive(liveLimits)
          const limits = hasReadableWindows(liveLimits)
            ? liveLimits
            : (withLiveBucketNames(
                fallback('antigravity', account.accountId, false),
                liveBuckets
              ) ?? liveLimits)
          const rawFetching = showsLive && provider.status === 'fetching'
          if (rawFetching) {
            anyUpdating = true
          }
          const isFetching = (rawFetching || readingsPending) && !hasReadableWindows(limits)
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
    lastUpdatedAt: newestLiveAt > 0 ? newestLiveAt : null,
    isUpdating: anyUpdating
  }
}
