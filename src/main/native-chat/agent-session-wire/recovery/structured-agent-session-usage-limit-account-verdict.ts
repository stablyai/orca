import * as demandEval from '#shared/agent-accounts/next-account-in-order'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { withoutResetWindows } from '#shared/agent-usage/rate-limits/without-reset-windows'
import {
  NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS,
  type NativeChatUsageLimitCut
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { legacyBlockerWindow } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { UsageLimitHoldCut } from './structured-agent-session-usage-limit-chain'
import type {
  UsageLimitAccountScope,
  UsageLimitAccountVerdict
} from './structured-agent-session-usage-limit-account-types'

type QRec = { provider: string; options?: { model?: string } } | null | undefined
export const recordQuotaDemand = (r: QRec, group?: string) => {
  const [p, model] = [r?.provider, r?.options?.model]
  return p === 'claude' || p === 'codex' || p === 'antigravity'
    ? demandEval.deriveAccountQuotaDemand({ provider: p, model, group: group || undefined })
    : undefined
}

export type UsageLimitAccountHold = {
  cut: string
  scope?: string
  account?: string
  demand?: string
  heldUntil?: number
  unknownReset?: boolean
  spentSeenAt?: number
  refreshedFor?: number
  bootstrapSince?: { reset: number; at: number }
}

const GRACE_MS = 15_000
const READING_WAIT_MS = 120_000
const REFUSAL_RECHECK_MS = 60_000
const UNKNOWN_RESET_ASK_MS = 10 * 60_000
const SESSION_WINDOW_MS = 5 * 60 * 60 * 1000
const SESSION_WINDOW_MINUTES = 300
const WEEKLY_WINDOW_MINUTES = 10_080
// Relative reset notices and polled bucket timestamps can drift slightly due to clock or rounding.
const ANTIGRAVITY_BUCKET_RESET_MATCH_MS = 5 * 60_000
// A reading can still lag a little under 100% right after a limit; a plan upgrade drops far below.
const RECOVERED_MAX_USED_PERCENT = 50
// Codex's text drops the seconds, so its date is read as the end of that minute.
const TEXT_RESET_ROUNDING_MS = 60_000

function antigravityWindowBucketsRecovered(
  scoped: NonNullable<ProviderRateLimits['buckets']>,
  window: 'session' | 'weekly'
): boolean {
  const targetMinutes = window === 'weekly' ? WEEKLY_WINDOW_MINUTES : SESSION_WINDOW_MINUTES
  const matching = scoped.filter((bucket) => bucket.windowMinutes === targetMinutes)
  return (
    matching.length > 0 &&
    matching.every((bucket) => bucket.usedPercent <= RECOVERED_MAX_USED_PERCENT)
  )
}

function antigravityStoppingWindowRecovered(
  cut: Omit<UsageLimitHoldCut, 'turnItemId'>,
  reading: ProviderRateLimits,
  allowUnnamed: boolean,
  demand: demandEval.AccountQuotaDemand | undefined
): boolean {
  if (!demand || demand.provider !== 'antigravity' || demand.scope === 'unknown') {
    return false
  }
  const scoped = (reading.buckets ?? []).filter((bucket) =>
    demandEval.antigravityBucketMatchesScope(bucket, demand.scope)
  )
  if (scoped.length === 0) {
    return false
  }
  if (cut.window) {
    return cut.window === 'session' || cut.window === 'weekly'
      ? antigravityWindowBucketsRecovered(scoped, cut.window)
      : false
  }
  if (!allowUnnamed) {
    return false
  }
  const exceedsSessionWindow =
    cut.turnEndedAt !== undefined && cut.resetsAt - cut.turnEndedAt > SESSION_WINDOW_MS
  const candidates = exceedsSessionWindow
    ? scoped.filter((bucket) => bucket.windowMinutes !== SESSION_WINDOW_MINUTES)
    : scoped
  const byReset = candidates.filter(
    (bucket) =>
      typeof bucket.resetsAt === 'number' &&
      Math.abs(bucket.resetsAt - cut.resetsAt) <= ANTIGRAVITY_BUCKET_RESET_MATCH_MS
  )
  if (byReset.length > 0) {
    const hasAmbiguousUnstamped = candidates.some((bucket) => typeof bucket.resetsAt !== 'number')
    if (!hasAmbiguousUnstamped) {
      return byReset.every((bucket) => bucket.usedPercent <= RECOVERED_MAX_USED_PERCENT)
    }
  }
  // A 5-hour window cannot reset more than 5 hours after the turn ended, so only weekly fits.
  // Never infer 'session' from remaining time alone: a weekly window near its reset also has <= 5h left.
  return exceedsSessionWindow ? antigravityWindowBucketsRecovered(scoped, 'weekly') : false
}

/** Only the window that stopped the turn counts: account room says nothing about a model's limit. */
export const stoppingWindowRecovered = (
  cut: Omit<UsageLimitHoldCut, 'turnItemId'>,
  reading: ProviderRateLimits,
  allowUnnamed: boolean,
  demand?: demandEval.AccountQuotaDemand
) => {
  if (reading.provider === 'antigravity') {
    return antigravityStoppingWindowRecovered(cut, reading, allowUnnamed, demand)
  }
  // Codex lacks a limit name when its own numbers read low, so only Claude guesses from the date.
  const windows = cut.window
    ? [cut.window]
    : !allowUnnamed
      ? [undefined]
      : cut.blockers?.length
        ? cut.blockers.map(legacyBlockerWindow)
        : reading.provider === 'claude' && cut.turnEndedAt !== undefined
          ? [cut.resetsAt - cut.turnEndedAt > SESSION_WINDOW_MS ? 'weekly' : 'session']
          : [undefined]
  return windows.every((window) => {
    if (window !== 'session' && window !== 'weekly') {
      return false
    }
    return (reading[window]?.usedPercent ?? 100) <= RECOVERED_MAX_USED_PERCENT
  })
}

/** One chain-0 fallback when a stop names no window or the account reports no 5-hour meter. */
const likelyWindowRecovered = (
  { window, blockers, codexModelLimit, resetsAt, turnEndedAt = resetsAt }: UsageLimitHoldCut,
  reading: ProviderRateLimits | null | undefined,
  current: ProviderRateLimits,
  allowUnnamed: boolean
) => {
  const meter =
    !reading?.session || resetsAt - turnEndedAt > SESSION_WINDOW_MS ? 'weekly' : 'session'
  return (
    allowUnnamed &&
    (current.provider === 'claude' || (current.provider === 'codex' && !codexModelLimit)) &&
    (!window || window === 'session') &&
    (blockers?.length ?? 0) <= (window ? 1 : 0) &&
    (current[meter]?.usedPercent ?? 100) <= RECOVERED_MAX_USED_PERCENT
  )
}

/** Codex names no window once its own numbers read low, so an earlier refusal in the chain names it. */
const chainStoppingWindow = (cut: UsageLimitHoldCut) => {
  const { window, blockers, chain, refused, resetsAt, launchAccount } = cut
  // Once per chain: every early try spends one of the few continues that later resets need.
  const earlier = !window && !blockers?.length && chain === 1 ? refused?.[0] : undefined
  const accountId = launchAccount?.route === 'system' ? null : launchAccount?.accountId
  return earlier?.resetsAt !== undefined &&
    earlier.id === accountId &&
    Math.abs(resetsAt - earlier.resetsAt) <= TEXT_RESET_ROUNDING_MS
    ? earlier.window
    : window
}

/** Some refusals only name a deadline. Room alone cannot identify their stopping window. */
const deadlineOnlyStopRecovered = (
  { window, blockers }: Pick<NativeChatUsageLimitCut, 'window' | 'blockers'>,
  turnEndedAt: number,
  reading: ProviderRateLimits,
  redeemedAt: number | undefined
) =>
  !window &&
  !blockers?.length &&
  redeemedAt !== undefined &&
  redeemedAt > turnEndedAt &&
  reading.updatedAt >= redeemedAt &&
  (reading.session?.usedPercent ?? 100) <= RECOVERED_MAX_USED_PERCENT &&
  (reading.weekly?.usedPercent ?? 100) < 100

// A headless host may still have the reading that prompted a refused early continue.
function staleRefusalAt(
  cut: UsageLimitHoldCut,
  reading: ProviderRateLimits | null | undefined,
  demand: demandEval.AccountQuotaDemand | undefined,
  now: number
) {
  const earlier = cut.refused?.[0]
  return !cut.window &&
    !cut.codexModelLimit &&
    !cut.resetFromSwitch &&
    cut.turnEndedAt !== undefined &&
    now < cut.resetsAt &&
    earlier &&
    reading &&
    reading.usageMetadata?.source !== 'live-session' &&
    reading.updatedAt > earlier.turnEndedAt &&
    reading.updatedAt <= cut.turnEndedAt &&
    demandEval.demandReadingShowsRoom(reading, demand, now)
    ? cut.turnEndedAt
    : undefined
}

export function accountHoldVerdict({
  cut,
  movedCut,
  awaitingRoom,
  relaunched,
  unnamedAfter = 0,
  scope,
  hold,
  demand,
  now,
  roomAt
}: {
  cut: UsageLimitHoldCut
  movedCut: boolean
  awaitingRoom: boolean
  relaunched: boolean
  unnamedAfter?: number
  scope: UsageLimitAccountScope | undefined
  hold: UsageLimitAccountHold
  demand?: demandEval.AccountQuotaDemand
  now: number
  roomAt: (
    account: string | undefined,
    reading: ProviderRateLimits | null | undefined,
    demand?: demandEval.AccountQuotaDemand
  ) => number | undefined
}): UsageLimitAccountVerdict {
  const dk = demand ? `${demand.provider}:${demand.scope}:${demand.integration ?? ''}` : undefined
  if (dk !== undefined && hold.demand !== undefined && hold.demand !== dk) {
    hold.heldUntil = hold.unknownReset = hold.spentSeenAt = hold.refreshedFor = undefined
    hold.bootstrapSince = undefined
  }
  hold.demand = dk ?? hold.demand
  const account = scope?.account
  const reading = account?.read()
  const currentReading = reading ? withoutResetWindows(reading, now) : reading
  const fresh = (since: number) =>
    reading?.status === 'ok' &&
    reading.usageMetadata?.source !== 'live-session' &&
    reading.updatedAt >= since
  const spent = (r: ProviderRateLimits | null | undefined, at?: number) =>
    account && r && demandEval.demandReadingSpentUntil(r, demand, at)
  const covering = fresh(cut.resetsAt) && spent(reading, cut.resetsAt)
  const anchor = Math.max(
    cut.resetsAt,
    hold.heldUntil ?? cut.resetsAt,
    (hold.unknownReset && hold.spentSeenAt) || cut.resetsAt,
    typeof covering === 'number' ? covering : cut.resetsAt
  )
  const spentUntil = spent(currentReading)
  const resolvesUnknown =
    hold.unknownReset === true &&
    typeof spentUntil === 'number' &&
    reading?.status === 'ok' &&
    reading.usageMetadata?.source !== 'live-session' &&
    reading.updatedAt > (hold.spentSeenAt ?? Number.NEGATIVE_INFINITY)
  // A spent reading always holds a still-recoverable moved or relaunched cut, even when the reading
  // itself is older than its turn. It cannot make an expired task eligible again. Only non-live room
  // clears an unknown reset, so a live-session reading without one can't latch it.
  if (
    reading &&
    (movedCut || relaunched) &&
    spentUntil !== undefined &&
    (spentUntil !== null || reading.usageMetadata?.source !== 'live-session') &&
    now - cut.resetsAt <= NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS
  ) {
    if (spentUntil === null) {
      hold.unknownReset = true
    } else {
      hold.unknownReset &&= !resolvesUnknown
      hold.heldUntil = Math.max(hold.heldUntil ?? spentUntil, spentUntil)
    }
    hold.spentSeenAt = Math.max(hold.spentSeenAt ?? reading.updatedAt, reading.updatedAt)
  }
  if (
    account &&
    reading &&
    fresh(movedCut ? (cut.turnEndedAt ?? Number.NEGATIVE_INFINITY) : cut.resetsAt) &&
    now - anchor <= NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS
  ) {
    if (typeof covering === 'number') {
      hold.heldUntil = Math.max(hold.heldUntil ?? covering, covering)
    }
    if (spentUntil !== undefined) {
      if (spentUntil === null) {
        hold.unknownReset = true
      } else {
        hold.unknownReset &&= !resolvesUnknown
        hold.heldUntil = Math.max(hold.heldUntil ?? spentUntil, spentUntil)
      }
      hold.spentSeenAt = Math.max(hold.spentSeenAt ?? reading.updatedAt, reading.updatedAt)
    } else if (
      currentReading &&
      !demandEval.hasOnlyElapsedDemandWindows(reading, currentReading, demand) &&
      fresh(cut.resetsAt) &&
      reading.updatedAt > (hold.spentSeenAt ?? Number.NEGATIVE_INFINITY)
    ) {
      if (hold.unknownReset || (hold.heldUntil ?? Number.NEGATIVE_INFINITY) > reading.updatedAt) {
        hold.heldUntil = reading.updatedAt
      }
      hold.unknownReset = false
    }
  }
  const window = reading?.provider === 'codex' ? chainStoppingWindow(cut) : cut.window
  const unnamedTry =
    cut.turnEndedAt !== undefined && cut.chain === 0 && cut.turnEndedAt > unnamedAfter
  const recovered = Boolean(
    currentReading &&
    stoppingWindowRecovered({ ...cut, window }, currentReading, unnamedTry, demand)
  )
  const namedRoom = Boolean(window && recovered)
  // A plan upgrade frees the same account's window while its reset stays the same.
  const sameAccountRoom =
    !movedCut &&
    (currentReading?.provider !== 'antigravity' ||
      (demand?.provider === 'antigravity' &&
        demand.scope !== 'unknown' &&
        demand.scope ===
          demandEval.deriveAccountQuotaDemand({
            provider: 'antigravity',
            model: cut.launchModel
          }).scope)) &&
    cut.turnEndedAt !== undefined &&
    currentReading &&
    currentReading.updatedAt >
      Math.max(cut.turnEndedAt, hold.spentSeenAt ?? Number.NEGATIVE_INFINITY) &&
    (recovered ||
      likelyWindowRecovered(cut, reading, currentReading, unnamedTry) ||
      deadlineOnlyStopRecovered(cut, cut.turnEndedAt, currentReading, account?.redeemedAt))
  // Room too old to schedule from never replaces the reset; the normal reading wait asks again.
  const room =
    !relaunched &&
    (movedCut || sameAccountRoom) &&
    currentReading &&
    fresh(cut.turnEndedAt ?? Number.NEGATIVE_INFINITY) &&
    now - currentReading.updatedAt <= NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS &&
    demandEval.demandReadingShowsRoom(currentReading, demand, now)
      ? currentReading.updatedAt
      : roomAt(account?.key, reading, demand)
  // Room read since a relaunch outranks any earlier spending, as it does for a resetless cut.
  if (relaunched && room !== undefined) {
    hold.unknownReset = false
  }
  const heldTo = Math.max(
    cut.resetsAt,
    hold.heldUntil ?? cut.resetsAt,
    (hold.unknownReset && hold.spentSeenAt) || cut.resetsAt
  )
  const roomReleases = room !== undefined && !hold.unknownReset && (awaitingRoom || room < heldTo)
  const releasedByRoom = roomReleases && awaitingRoom
  const resetsAt = roomReleases ? room : heldTo
  let waitFrom = resetsAt + GRACE_MS
  if (!account && scope?.bootstrap && now >= waitFrom) {
    if (hold.bootstrapSince?.reset !== resetsAt) {
      hold.bootstrapSince = { reset: resetsAt, at: now }
    }
    waitFrom = Math.max(waitFrom, hold.bootstrapSince.at)
  }
  return {
    resetsAt,
    unknownReset: hold.unknownReset === true,
    awaitingReading:
      (account ? Boolean(account.refresh) && !fresh(resetsAt) : scope?.bootstrap !== undefined) &&
      now >= waitFrom &&
      now < waitFrom + READING_WAIT_MS,
    awaitingRoom: awaitingRoom && room === undefined,
    releasedByRoom,
    staleRefusalAt:
      namedRoom && !movedCut && !relaunched
        ? staleRefusalAt(cut, currentReading, demand, now)
        : undefined,
    ...(roomReleases && sameAccountRoom && !relaunched && !cut.resetFromSwitch && now < cut.resetsAt
      ? { early: namedRoom ? 'named' : 'unnamed' }
      : {})
  }
}

export function accountHoldReadiness({
  hold,
  record,
  scope,
  now,
  sweep,
  movedFree
}: {
  hold: UsageLimitAccountVerdict
  record: UsageLimitAccountHold | undefined
  scope: UsageLimitAccountScope | undefined
  now: number
  sweep?: { retryAt: number }
  movedFree: boolean
}) {
  if (hold.awaitingRoom || hold.unknownReset) {
    if (hold.unknownReset) {
      scope?.account?.refresh?.(UNKNOWN_RESET_ASK_MS)
    }
    return 'reading_unknown_reset'
  }
  const waitUntil = hold.resetsAt + (hold.releasedByRoom || movedFree ? 0 : GRACE_MS)
  if (now < waitUntil || now < (sweep?.retryAt ?? 0)) {
    const refusedAt = hold.staleRefusalAt
    if (
      sweep &&
      now >= sweep.retryAt &&
      refusedAt !== undefined &&
      now >= refusedAt + REFUSAL_RECHECK_MS &&
      record &&
      record.refreshedFor !== refusedAt &&
      scope?.account?.refresh?.(REFUSAL_RECHECK_MS)
    ) {
      record.refreshedFor = refusedAt
    }
    return now < waitUntil ? 'reading_spent' : 'send_refused'
  }
  if (movedFree) {
    return 'ready'
  }
  const refresh = scope?.account?.refresh ?? scope?.bootstrap
  if (
    hold.awaitingReading &&
    record &&
    refresh &&
    record.refreshedFor !== hold.resetsAt &&
    refresh()
  ) {
    record.refreshedFor = hold.resetsAt
  }
  return hold.awaitingReading ? 'reading_stale' : 'ready'
}
