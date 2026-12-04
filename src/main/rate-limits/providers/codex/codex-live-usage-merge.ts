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
import type { RpcRateLimitResetCredits } from './codex-reset-credit-client'
import { hasKnownProvenanceChange } from '../../service/service-result-policy'
import {
  buildCodexLiveReading,
  hasNewerObservedField,
  isSameWindow,
  mergeCodexFields,
  stampReadingFields,
  usablePlan,
  type CodexFieldObservedAt
} from './codex-live-usage-fields'

export type { CodexFieldObservedAt } from './codex-live-usage-fields'
export type CodexLiveUsageMergeResult =
  | { rateLimits: ProviderRateLimits; fieldObservedAt: CodexFieldObservedAt }
  | { rateLimits: null; refreshObservedAt: CodexFieldObservedAt }
  | null

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const tsVal = (v: unknown) =>
  typeof v === 'number' || typeof v === 'string' || v === null ? v : undefined

function readResetCredits(v: unknown): RpcRateLimitResetCredits | undefined {
  if (!isRec(v)) {
    return undefined
  }
  const num = (x: unknown) => (typeof x === 'number' ? x : undefined)
  const entry = (e: Record<string, unknown>) => ({
    status: typeof e.status === 'string' ? e.status : undefined,
    expiresAt: tsVal(e.expiresAt),
    grantedAt: tsVal(e.grantedAt)
  })
  return {
    availableCount: num(v.availableCount),
    totalEarnedCount: num(v.totalEarnedCount),
    nextExpiresAt: v.nextExpiresAt === null ? null : num(v.nextExpiresAt),
    credits: Array.isArray(v.credits) ? v.credits.filter(isRec).map(entry) : undefined
  }
}

export function mergeCodexLiveUsage(input: {
  event: unknown
  previous: ProviderRateLimits | null
  previousObserved: CodexFieldObservedAt | undefined
  account: UsageReadingAccount
  now: number
  dedupeMs: number
}): CodexLiveUsageMergeResult {
  const { previous: prev, previousObserved: prevObs, account, now, dedupeMs } = input
  const env = isRec(input.event) && 'payload' in input.event ? input.event : null
  const rObs = env?.observedAt
  const obsAt =
    typeof rObs === 'number' && Number.isFinite(rObs) && rObs > 0 ? Math.min(rObs, now) : now
  const payload = env ? env.payload : input.event
  const raw = readCodexAccountRateLimits(payload)
  if (!raw) {
    return null
  }
  const resetCredits = isRec(payload) ? readResetCredits(payload.rateLimitResetCredits) : undefined
  const m = mergeCodexFields(prev, prevObs, { kind: 'live', raw, resetCredits }, obsAt, now)
  if ((!m.session && !m.weekly && !m.monthly) || !m.anyAccepted) {
    return null
  }
  const unchanged =
    prev?.status === 'ok' &&
    isSameWindow(prev.session, m.session) &&
    isSameWindow(prev.weekly, m.weekly) &&
    isSameWindow(prev.monthly ?? null, m.monthly) &&
    isDeepStrictEqual(prev.extraUsage ?? null, m.extraUsage ?? null) &&
    usablePlan(prev.planType) === m.planType &&
    isDeepStrictEqual(prev.rateLimitResetCredits, m.rateLimitResetCredits)
  if (unchanged) {
    if (m.anyRejected) {
      return null
    }
    if (prev?.usageMetadata?.source !== 'live-session' || now - prev.updatedAt < dedupeMs) {
      return { rateLimits: null, refreshObservedAt: m.fieldObservedAt }
    }
  }
  const retryAtMs = prev?.usageMetadata?.retryAtMs
  const updatedAt = Math.min(now, Math.max(prev?.updatedAt ?? 0, obsAt))
  const meta = retryAtMs !== undefined ? { retryAtMs } : undefined
  const reading = buildCodexLiveReading(m, updatedAt, undefined, meta)
  const rateLimits = withUsageReadingAccount(reading, account)
  return { rateLimits, fieldObservedAt: m.fieldObservedAt }
}

export function mergeCodexFetchAlongsideLive(input: {
  fresh: ProviderRateLimits
  before: ProviderRateLimits | null
  beforeObserved: CodexFieldObservedAt | undefined
  current: ProviderRateLimits | null
  currentObserved: CodexFieldObservedAt | undefined
  startedAt: number
  now: number
  applyStalePolicy: (f: ProviderRateLimits, p: ProviderRateLimits | null) => ProviderRateLimits
}): { rateLimits: ProviderRateLimits; fieldObservedAt?: CodexFieldObservedAt } {
  const { fresh, before, beforeObserved, current: cur, startedAt, now } = input
  const curObs = input.currentObserved
  const obsAt = Math.min(startedAt, fresh.updatedAt || startedAt, now)
  const settle = (p: ProviderRateLimits | null, pObs: CodexFieldObservedAt | undefined) => {
    const s = input.applyStalePolicy(fresh, p)
    if (s.status === 'ok') {
      return { rateLimits: s, fieldObservedAt: stampReadingFields(s, obsAt) }
    }
    if (s.status === 'error' && p && (s.session || s.weekly || s.monthly)) {
      return { rateLimits: s, fieldObservedAt: pObs ?? stampReadingFields(p, p.updatedAt) }
    }
    return { rateLimits: s }
  }
  const newer = hasNewerObservedField(curObs, obsAt)
  if (!cur || (cur === before && !newer)) {
    return settle(before, beforeObserved)
  }
  const liveAcct = cur.usageMetadata?.readingAccount
  const freshAcct = fresh.usageMetadata?.readingAccount
  const sameSlot =
    !hasKnownProvenanceChange(cur, fresh) &&
    (!liveAcct || !freshAcct || isSameUsageSlot(liveAcct, freshAcct))
  const authOrUnavail =
    fresh.status === 'unavailable' ||
    isCodexUsageSignInRequired(fresh) ||
    isCodexUsageUnavailable(fresh)
  if (sameSlot && authOrUnavail) {
    return settle(before, beforeObserved)
  }
  const live = cur.usageMetadata?.source === 'live-session'
  if (!sameSlot || cur.status !== 'ok' || (!live && !newer)) {
    return sameSlot ? settle(cur, curObs) : { rateLimits: cur, fieldObservedAt: curObs }
  }
  if (fresh.status !== 'ok') {
    const retryAtMs = fresh.usageMetadata?.retryAtMs
    const next = retryAtMs ? { ...cur, usageMetadata: { ...cur.usageMetadata, retryAtMs } } : cur
    return { rateLimits: next, fieldObservedAt: curObs }
  }
  const m = mergeCodexFields(cur, curObs, { kind: 'fetch', fresh }, obsAt, now)
  const readingAccount = liveAcct ?? freshAcct
  const forceLive = m.keptFromBase && cur.usageMetadata?.source === 'live-session'
  const src = m.keptFromBase ? cur.usageMetadata?.source : fresh.usageMetadata?.source
  const meta = {
    ...fresh.usageMetadata,
    ...(src ? { source: src, lastSuccessfulSource: src } : {}),
    ...(readingAccount ? { readingAccount } : {})
  }
  const updatedAt = Math.min(now, Math.max(cur.updatedAt, obsAt))
  return {
    rateLimits: buildCodexLiveReading(m, updatedAt, fresh, meta, forceLive),
    fieldObservedAt: m.fieldObservedAt
  }
}
