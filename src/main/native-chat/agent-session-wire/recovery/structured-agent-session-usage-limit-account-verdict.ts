import {
  canonicalCooldownPayerId,
  effectiveCutCooldownResetAt
} from '#shared/agent-accounts/account-cooldown-codec'
import * as demandEval from '#shared/agent-accounts/next-account-in-order'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { withoutResetWindows } from '#shared/agent-usage/rate-limits/without-reset-windows'
import { NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  usageLimitAccountKey,
  type UsageLimitHoldCut
} from './structured-agent-session-usage-limit-chain'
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
const MAX_EARLY_TRIES_PER_BLOCK = 2
const TEXT_RESET_ROUNDING_MS = 60_000

const normId = (id: string | null) =>
  id !== null ? canonicalCooldownPayerId('antigravity', id) : null

/** Block start and refused automatic early tries, preferring the journal-derived block. */
function usageLimitBlock(
  cut: Pick<UsageLimitHoldCut, 'turnEndedAt' | 'launchAccount' | 'refused' | 'chain' | 'block'>,
  now: number
): { startedAt?: number; earlyTries: number } {
  if (cut.block) {
    return cut.block
  }
  const [at, id, refused] = [
    cut.turnEndedAt ?? now,
    usageLimitAccountKey(cut.launchAccount),
    cut.refused ?? []
  ]
  const missing = Math.max(0, (cut.chain ?? 0) - refused.length)
  const active = refused.filter(
    (e) =>
      (id === undefined || e.id === undefined || normId(e.id) === id) &&
      effectiveCutCooldownResetAt(e, at) > at
  )
  const startedAt =
    cut.turnEndedAt === undefined
      ? undefined
      : missing > 0
        ? 0
        : Math.min(cut.turnEndedAt, ...active.map((e) => e.turnEndedAt))
  return { startedAt, earlyTries: active.length + missing }
}

/** When this account's current usage-limit block first began, across refused early retries. */
export const usageLimitBlockStartedAt = (
  cut: Pick<UsageLimitHoldCut, 'turnEndedAt' | 'launchAccount' | 'refused' | 'chain' | 'block'>
) => usageLimitBlock(cut, cut.turnEndedAt ?? 0).startedAt

/** True when a stop names a limit that the reading does not carry (Opus/Sonnet week, credits, Codex per-model). */
export const usageLimitUnmetered = (
  cut: Pick<UsageLimitHoldCut, 'window' | 'blockers' | 'codexModelLimit'>,
  reading?: ProviderRateLimits | null
): boolean => {
  const codexWin =
    cut.window === 'session' ||
    cut.window === 'weekly' ||
    Boolean(cut.blockers?.some((b) => b.provider === 'codex' && b.scope === 'window'))
  return Boolean(
    (cut.codexModelLimit && !codexWin) ||
    cut.window === 'credits' ||
    (cut.window === 'weeklyModel' && !cut.blockers?.length) ||
    cut.blockers?.some(
      (b) =>
        b.scope === 'credits' ||
        (b.provider === 'claude' &&
          (b.scope === 'ordinaryWeekly' ||
            (b.scope === 'fableWeekly' && reading !== undefined && !reading?.fableWeekly)))
    )
  )
}

// Recheck only the population main rechecks: a Codex chain-1 date-only refusal after a named window.
function staleRefusalAt(
  cut: UsageLimitHoldCut,
  cur: ProviderRateLimits | null | undefined,
  demand: demandEval.AccountQuotaDemand | undefined,
  now: number
) {
  const e =
    cur?.provider === 'codex' && !cut.window && !cut.blockers?.length && cut.chain === 1
      ? cut.refused?.[0]
      : undefined
  const win = e?.window === 'session' || e?.window === 'weekly' ? e.window : undefined
  const acct = usageLimitAccountKey(cut.launchAccount)
  const same =
    win &&
    acct !== undefined &&
    e!.id === acct &&
    e!.resetsAt !== undefined &&
    !cut.codexModelLimit &&
    !cut.resetFromSwitch &&
    cut.turnEndedAt !== undefined &&
    now < cut.resetsAt &&
    usageLimitBlock(cut, now).earlyTries < MAX_EARLY_TRIES_PER_BLOCK &&
    Math.abs(cut.resetsAt - e!.resetsAt) <= TEXT_RESET_ROUNDING_MS
  return same &&
    (cur![win]?.usedPercent ?? 100) <= 50 &&
    cur!.usageMetadata?.source !== 'live-session' &&
    cur!.updatedAt > e!.turnEndedAt &&
    cur!.updatedAt <= cut.turnEndedAt! &&
    demandEval.demandReadingShowsRoom(cur!, demand, now)
    ? cut.turnEndedAt
    : undefined
}

function earlyContinueCheck(
  cut: UsageLimitHoldCut,
  reading: ProviderRateLimits | null | undefined,
  cur: ProviderRateLimits | null | undefined,
  demand: demandEval.AccountQuotaDemand | undefined,
  scope: UsageLimitAccountScope | undefined,
  hold: UsageLimitAccountHold,
  now: number
): boolean {
  const p = reading?.provider ?? demand?.provider
  if (!reading || usageLimitUnmetered(cut, cur)) {
    return false
  }
  const fable =
    p === 'claude' &&
    (cut.blockers?.some((b) => b.provider === 'claude' && b.scope === 'fableWeekly') ||
      demandEval.isFableModel(cut.model))
  const stopped =
    fable && demand?.provider === 'claude' ? { ...demand, scope: 'fable' as const } : demand
  const next = scope?.nextDemand ?? (stopped !== demand ? demand : undefined)
  if (
    !demandEval.demandReadingClear(reading, stopped, now) ||
    (next && next.scope !== 'unknown' && !demandEval.demandReadingClear(reading, next, now))
  ) {
    return false
  }
  return reading.updatedAt > Math.max(cut.turnEndedAt!, hold.spentSeenAt ?? -Infinity)
}

export function accountHoldVerdict({
  cut,
  movedCut,
  overdueFrom = cut.resetsAt,
  awaitingRoom,
  relaunched,
  noEarly = false,
  scope,
  hold,
  demand,
  now,
  roomAt
}: {
  cut: UsageLimitHoldCut
  movedCut: boolean
  overdueFrom?: number
  awaitingRoom: boolean
  relaunched: boolean
  noEarly?: boolean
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
  const canEarly = !noEarly && !movedCut && !relaunched
  const earlyEligible =
    canEarly &&
    !cut.resetFromSwitch &&
    cut.turnEndedAt !== undefined &&
    now < cut.resetsAt &&
    (cut.chain ?? 0) < USAGE_LIMIT_CONTINUE_CHAIN_LIMIT - 1 &&
    usageLimitBlock(cut, now).earlyTries < MAX_EARLY_TRIES_PER_BLOCK
  const reading = account?.read() ?? (earlyEligible ? scope?.earlyReading?.(cut, now) : undefined)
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
    now - overdueFrom <= NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS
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
    now - Math.max(anchor, overdueFrom) <= NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS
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
  const sameAccountRoom =
    earlyEligible && earlyContinueCheck(cut, reading, currentReading, demand, scope, hold, now)
  // Room too old to schedule from never replaces the reset; the normal reading wait asks again.
  const room =
    !relaunched &&
    (movedCut || sameAccountRoom) &&
    currentReading &&
    fresh(cut.turnEndedAt ?? Number.NEGATIVE_INFINITY) &&
    now - currentReading.updatedAt <= NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS &&
    (sameAccountRoom || demandEval.demandReadingShowsRoom(currentReading, demand, now))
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
      (account ? !fresh(resetsAt) : scope?.bootstrap !== undefined) &&
      now >= waitFrom &&
      now < waitFrom + READING_WAIT_MS,
    awaitingRoom: awaitingRoom && room === undefined,
    releasedByRoom,
    staleRefusalAt: canEarly ? staleRefusalAt(cut, currentReading, demand, now) : undefined,
    ...(roomReleases && sameAccountRoom
      ? { early: cut.window || cut.blockers?.length ? 'named' : 'unnamed' }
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
      scope?.account?.refresh(UNKNOWN_RESET_ASK_MS)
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
      scope?.account?.refresh(REFUSAL_RECHECK_MS)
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
