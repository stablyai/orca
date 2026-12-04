import { isDeepStrictEqual } from 'node:util'
import type {
  ProviderRateLimits,
  UsageReadingAccount
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isSameUsageSlot } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import {
  isCodexUsageSignInRequired,
  isCodexUsageUnavailable
} from '../../../../shared/agent-accounts/codex/codex-auth-errors'
import { withUsageReadingAccount } from '../usage-reading-account'
import { readCodexAccountRateLimits } from './codex-rate-limit-window-classification'
import { mapCodexRpcRateLimits, type RpcRateLimitsResponse } from './codex-rpc-rate-limit-mapper'
import { hasKnownProvenanceChange } from '../../service/service-result-policy'
import {
  buildCodexLiveReading,
  isSameWindow,
  mergeCodexFields,
  stampReadingFields,
  usablePlan,
  type CodexFieldObservedAt
} from './codex-live-usage-fields'

export type { CodexFieldObservedAt } from './codex-live-usage-fields'

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export function mergeCodexLiveUsage(input: {
  event: unknown
  previous: ProviderRateLimits | null
  previousObserved: CodexFieldObservedAt | undefined
  account: UsageReadingAccount
  now: number
  dedupeMs: number
}): { rateLimits: ProviderRateLimits; fieldObservedAt: CodexFieldObservedAt } | null {
  const { previous, previousObserved, account, now, dedupeMs } = input
  const envelope = isRecord(input.event) && 'payload' in input.event ? input.event : null
  const rawObs = envelope?.observedAt
  const observedAt =
    typeof rawObs === 'number' && Number.isFinite(rawObs) && rawObs > 0
      ? Math.min(rawObs, now)
      : now
  const payload = envelope ? envelope.payload : input.event
  const raw = readCodexAccountRateLimits(payload)
  if (!raw) {
    return null
  }
  const wrapper: RpcRateLimitsResponse = {
    rateLimits: raw,
    ...(isRecord(payload) && isRecord(payload.rateLimitResetCredits)
      ? { rateLimitResetCredits: payload.rateLimitResetCredits }
      : {})
  }
  const merged = mergeCodexFields(
    previous,
    previousObserved,
    mapCodexRpcRateLimits(wrapper),
    observedAt,
    now,
    isRecord(raw.credits),
    false
  )
  if ((!merged.session && !merged.weekly && !merged.monthly) || !merged.anyAccepted) {
    return null
  }
  const unchanged =
    previous?.status === 'ok' &&
    isSameWindow(previous.session, merged.session) &&
    isSameWindow(previous.weekly, merged.weekly) &&
    isSameWindow(previous.monthly ?? null, merged.monthly) &&
    isDeepStrictEqual(previous.extraUsage ?? null, merged.extraUsage ?? null) &&
    usablePlan(previous.planType) === merged.planType &&
    isDeepStrictEqual(previous.rateLimitResetCredits, merged.rateLimitResetCredits)
  if (
    unchanged &&
    (merged.anyRejected ||
      (previous?.usageMetadata?.source === 'live-session' && now - previous.updatedAt < dedupeMs))
  ) {
    return null
  }
  const retryAtMs = previous?.usageMetadata?.retryAtMs
  const rateLimits = withUsageReadingAccount(
    buildCodexLiveReading(
      merged,
      Math.min(now, Math.max(previous?.updatedAt ?? 0, observedAt)),
      undefined,
      retryAtMs !== undefined ? { retryAtMs } : undefined
    ),
    account
  )
  return { rateLimits, fieldObservedAt: merged.fieldObservedAt }
}

export function mergeCodexFetchAlongsideLive(input: {
  fresh: ProviderRateLimits
  before: ProviderRateLimits | null
  current: ProviderRateLimits | null
  currentObserved: CodexFieldObservedAt | undefined
  startedAt: number
  now: number
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    prev: ProviderRateLimits | null
  ) => ProviderRateLimits
}): { rateLimits: ProviderRateLimits; fieldObservedAt?: CodexFieldObservedAt } {
  const { fresh, before, current, currentObserved, startedAt, now, applyStalePolicy } = input
  const fetchedObservedAt = Math.min(startedAt, fresh.updatedAt || startedAt, now)
  if (!current || current === before) {
    const settled = applyStalePolicy(fresh, before)
    return {
      rateLimits: settled,
      ...(settled.status === 'ok'
        ? { fieldObservedAt: stampReadingFields(settled, fetchedObservedAt) }
        : {})
    }
  }
  const liveAccount = current.usageMetadata?.readingAccount
  const fetchedAccount = fresh.usageMetadata?.readingAccount
  const sameSlot =
    !hasKnownProvenanceChange(current, fresh) &&
    (!liveAccount || !fetchedAccount || isSameUsageSlot(liveAccount, fetchedAccount))
  if (
    sameSlot &&
    (fresh.status === 'unavailable' ||
      isCodexUsageSignInRequired(fresh) ||
      isCodexUsageUnavailable(fresh))
  ) {
    return { rateLimits: applyStalePolicy(fresh, before) }
  }
  if (!sameSlot || current.status !== 'ok' || current.usageMetadata?.source !== 'live-session') {
    return { rateLimits: sameSlot ? applyStalePolicy(fresh, current) : current }
  }
  if (fresh.status !== 'ok') {
    const retryAtMs = fresh.usageMetadata?.retryAtMs
    return {
      rateLimits: retryAtMs
        ? { ...current, usageMetadata: { ...current.usageMetadata, retryAtMs } }
        : current,
      fieldObservedAt: currentObserved
    }
  }
  const merged = mergeCodexFields(
    current,
    currentObserved,
    fresh,
    fetchedObservedAt,
    now,
    fresh.extraUsage !== undefined,
    true
  )
  const readingAccount =
    current.usageMetadata?.readingAccount ?? fresh.usageMetadata?.readingAccount
  return {
    rateLimits: buildCodexLiveReading(
      merged,
      Math.min(now, Math.max(current.updatedAt, fetchedObservedAt)),
      fresh,
      { ...fresh.usageMetadata, ...(readingAccount ? { readingAccount } : {}) }
    ),
    fieldObservedAt: merged.fieldObservedAt
  }
}
