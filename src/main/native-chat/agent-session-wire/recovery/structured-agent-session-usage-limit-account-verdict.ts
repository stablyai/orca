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
  roomAt?: number
  refreshedFor?: number
  bootstrapSince?: { reset: number; at: number }
}

const GRACE_MS = 15_000
const READING_WAIT_MS = 120_000
const REFUSAL_RECHECK_MS = 60_000
const UNKNOWN_RESET_ASK_MS = 10 * 60_000
const SESSION_WINDOW_MS = 5 * 60 * 60 * 1000
// A reading can still lag a little under 100% right after a limit; a plan upgrade drops far below.
const RECOVERED_MAX_USED_PERCENT = 50
// Codex's text drops the seconds, so its date is read as the end of that minute.
const TEXT_RESET_ROUNDING_MS = 60_000

/** Only the window that stopped the turn counts: account room says nothing about a model's limit. */
export const stoppingWindowRecovered = (
  cut: Omit<UsageLimitHoldCut, 'turnItemId'>,
  reading: ProviderRateLimits,
  allowUnnamed: boolean
) => {
  // Its account-wide windows mix the model groups; recoveredGroup reads the one that stopped.
  if (reading.provider === 'antigravity') {
    return false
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
  return windows.every(
    (window) =>
      (window === 'session' || window === 'weekly') &&
      (reading[window]?.usedPercent ?? 100) <= RECOVERED_MAX_USED_PERCENT
  )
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

function recoveredGroup(
  { window, resetsAt, turnEndedAt = resetsAt }: UsageLimitHoldCut,
  reading: ProviderRateLimits | null | undefined,
  demand: demandEval.AccountQuotaDemand | undefined,
  scope: UsageLimitAccountScope | undefined,
  unnamedTry: boolean,
  now: number
) {
  const next = scope?.nextDemand
  return (
    unnamedTry &&
    reading?.provider === 'antigravity' &&
    reading.error === null &&
    !reading.usageMetadata?.hydrated &&
    demand !== undefined &&
    demandEval.antigravityGroupRecovered(
      reading,
      withoutResetWindows(reading, now),
      demand,
      window === 'weekly' || resetsAt - turnEndedAt > SESSION_WINDOW_MS ? 10_080 : 300,
      RECOVERED_MAX_USED_PERCENT
    ) &&
    (!next || next.scope === 'unknown' || demandEval.demandReadingShowsRoom(reading, next, now))
  )
}

function resolveFreshRoom(args: {
  cut: UsageLimitHoldCut
  movedCut: boolean
  relaunched: boolean
  sameAccountRoom: boolean
  agyRecovered: boolean
  reading: ProviderRateLimits | null | undefined
  currentReading: ProviderRateLimits | null | undefined
  demand: demandEval.AccountQuotaDemand | undefined
  fresh: (since: number) => boolean
  now: number
}): number | undefined {
  const { cut, movedCut, relaunched, sameAccountRoom, agyRecovered } = args
  const { reading, currentReading, demand, fresh, now } = args
  if (
    relaunched ||
    (!movedCut && !sameAccountRoom) ||
    !currentReading ||
    !fresh(cut.turnEndedAt ?? Number.NEGATIVE_INFINITY) ||
    now - currentReading.updatedAt > NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS
  ) {
    return undefined
  }
  const elapsedSpent =
    !movedCut &&
    reading != null &&
    reading !== currentReading &&
    demandEval.demandReadingSpentUntil(reading, demand) !== undefined
  if (elapsedSpent) {
    return undefined
  }
  return agyRecovered || demandEval.demandReadingShowsRoom(currentReading, demand, now)
    ? currentReading.updatedAt
    : undefined
}

function reconcileSameAccountRoomLatch(args: {
  hold: UsageLimitAccountHold
  movedCut: boolean
  relaunched: boolean
  namedRoom: boolean
  freshRoom: number | undefined
  reading: ProviderRateLimits | null | undefined
  spentUntil: number | null | undefined
}): number | undefined {
  const { hold, movedCut, relaunched, namedRoom, freshRoom, reading, spentUntil } = args
  if (movedCut || relaunched) {
    hold.roomAt = undefined
    return undefined
  }
  const spentAgain =
    hold.roomAt !== undefined &&
    reading?.status === 'ok' &&
    reading.usageMetadata?.source !== 'live-session' &&
    !reading.usageMetadata?.hydrated &&
    reading.updatedAt > hold.roomAt &&
    spentUntil !== undefined
  if (spentAgain) {
    hold.roomAt = undefined
  }
  if (namedRoom && freshRoom !== undefined) {
    hold.roomAt ??= freshRoom
  }
  return hold.roomAt
}

function earlyRoomKind(args: {
  roomReleases: boolean
  sameAccountRoom: boolean
  namedRoom: boolean
  latchedRoom: number | undefined
  relaunched: boolean
  resetFromSwitch: boolean | undefined
  now: number
  cutResetsAt: number
}): 'named' | 'unnamed' | undefined {
  const { roomReleases, sameAccountRoom, namedRoom, latchedRoom } = args
  if (!roomReleases || args.relaunched || args.resetFromSwitch || args.now >= args.cutResetsAt) {
    return undefined
  }
  if (latchedRoom !== undefined || (sameAccountRoom && namedRoom)) {
    return 'named'
  }
  return sameAccountRoom ? 'unnamed' : undefined
}

export function accountHoldVerdict({
  cut,
  movedCut,
  overdueFrom = cut.resetsAt,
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
  overdueFrom?: number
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
    hold.bootstrapSince = hold.roomAt = undefined
  }
  hold.demand = dk ?? hold.demand
  const account = scope?.account
  const reading = account?.read() ?? scope?.earlyReading?.(cut, now)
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
  const window = reading?.provider === 'codex' ? chainStoppingWindow(cut) : cut.window
  const unnamedTry =
    cut.turnEndedAt !== undefined && cut.chain === 0 && cut.turnEndedAt > unnamedAfter
  const recovered = Boolean(
    currentReading && stoppingWindowRecovered({ ...cut, window }, currentReading, unnamedTry)
  )
  const namedRoom = Boolean(window && recovered)
  const agyRecovered = recoveredGroup(cut, reading, demand, scope, unnamedTry, now)
  // A plan upgrade frees the same account's window while its reset stays the same.
  const sameAccountRoom =
    !movedCut &&
    cut.turnEndedAt !== undefined &&
    currentReading != null &&
    currentReading.updatedAt >
      Math.max(cut.turnEndedAt, hold.spentSeenAt ?? Number.NEGATIVE_INFINITY) &&
    (agyRecovered ||
      recovered ||
      likelyWindowRecovered(cut, reading, currentReading, unnamedTry) ||
      deadlineOnlyStopRecovered(cut, cut.turnEndedAt, currentReading, account?.redeemedAt))
  // Room too old to schedule from never replaces the reset; the normal reading wait asks again.
  const freshRoom = resolveFreshRoom({
    cut,
    movedCut,
    relaunched,
    sameAccountRoom,
    agyRecovered,
    reading,
    currentReading,
    demand,
    fresh,
    now
  })
  const latchedRoom = reconcileSameAccountRoomLatch({
    hold,
    movedCut,
    relaunched,
    namedRoom,
    freshRoom,
    reading,
    spentUntil
  })
  const room = latchedRoom ?? freshRoom ?? roomAt(account?.key, reading, demand)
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
  const early = earlyRoomKind({
    roomReleases,
    sameAccountRoom,
    namedRoom,
    latchedRoom,
    relaunched,
    resetFromSwitch: cut.resetFromSwitch,
    now,
    cutResetsAt: cut.resetsAt
  })
  return {
    resetsAt,
    unknownReset: hold.unknownReset === true,
    awaitingReading:
      (account ? !fresh(resetsAt) : scope?.bootstrap !== undefined) &&
      now >= waitFrom &&
      now < waitFrom + READING_WAIT_MS,
    awaitingRoom: awaitingRoom && room === undefined,
    releasedByRoom,
    staleRefusalAt:
      namedRoom && !movedCut && !relaunched
        ? staleRefusalAt(cut, currentReading, demand, now)
        : undefined,
    ...(early ? { early } : {})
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
