import * as demandEval from '../../../../shared/agent-accounts/next-account-in-order'
import { overageCarriesTurns } from '../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { withoutResetWindows } from '../../../../shared/agent-usage/rate-limits/without-reset-windows'
import {
  NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS,
  type NativeChatUsageLimitCut
} from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { SwitchReset } from './structured-agent-session-usage-limit-chain'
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
  unknownWindows?: Map<string, number>
  resolvedWindows?: Map<string, number>
  spentSeenAt?: number
  refreshedFor?: number
  bootstrapSince?: { reset: number; at: number }
}

const GRACE_MS = 15_000
const READING_WAIT_MS = 120_000
const UNKNOWN_RESET_ASK_MS = 10 * 60_000
// A reading can still lag a little under 100% right after a limit; a plan upgrade drops far below.
const RECOVERED_MAX_USED_PERCENT = 50
const isFiniteReset = (n: number | null | undefined): n is number =>
  typeof n === 'number' && Number.isFinite(n)

/** Only the window that stopped the turn counts: account room says nothing about a model's limit. */
const stoppingWindowRecovered = (
  { window }: Pick<NativeChatUsageLimitCut, 'window'>,
  reading: ProviderRateLimits
) =>
  (window === 'session' || window === 'weekly') &&
  (reading[window]?.usedPercent ?? 100) <= RECOVERED_MAX_USED_PERCENT

function foldAuthoritativeReading(
  hold: UsageLimitAccountHold,
  reading: ProviderRateLimits,
  currentReading: ProviderRateLimits,
  demand: demandEval.AccountQuotaDemand | undefined
): { sawSpent: boolean; clearedUnknown: boolean } {
  const unknown = hold.unknownWindows
  const hadUnknown = (unknown?.size ?? 0) > 0
  if (overageCarriesTurns(reading.extraUsage)) {
    if (unknown) {
      for (const [key, seenAt] of unknown) {
        if (reading.updatedAt > seenAt) {
          unknown.delete(key)
          ;(hold.resolvedWindows ??= new Map()).set(key, reading.updatedAt)
        }
      }
    }
    return { sawSpent: false, clearedUnknown: hadUnknown && (unknown?.size ?? 0) === 0 }
  }
  const currentKeys = new Set(
    demandEval.demandRateLimitWindows(currentReading, demand).map(({ key }) => key)
  )
  let sawSpent = false
  for (const { key, window } of demandEval.demandRateLimitWindows(reading, demand)) {
    const unknownAt = unknown?.get(key)
    const newerThanUnknown = unknownAt !== undefined && reading.updatedAt > unknownAt
    if (window.usedPercent >= 100) {
      if (isFiniteReset(window.resetsAt)) {
        const isCurrent = currentKeys.has(key)
        if (isCurrent || newerThanUnknown) {
          sawSpent = true
          hold.heldUntil = Math.max(hold.heldUntil ?? window.resetsAt, window.resetsAt)
        }
        if (newerThanUnknown) {
          unknown?.delete(key)
          ;(hold.resolvedWindows ??= new Map()).set(key, reading.updatedAt)
        }
      } else if (
        reading.updatedAt >= (hold.spentSeenAt ?? Number.NEGATIVE_INFINITY) &&
        reading.updatedAt > (hold.resolvedWindows?.get(key) ?? Number.NEGATIVE_INFINITY)
      ) {
        sawSpent = true
        ;(hold.unknownWindows ??= new Map()).set(key, reading.updatedAt)
      }
    } else if (newerThanUnknown && currentKeys.has(key)) {
      unknown?.delete(key)
      ;(hold.resolvedWindows ??= new Map()).set(key, reading.updatedAt)
    }
  }
  return { sawSpent, clearedUnknown: hadUnknown && (hold.unknownWindows?.size ?? 0) === 0 }
}

export function accountHoldVerdict({
  cut,
  movedCut,
  awaitingRoom,
  relaunched,
  scope,
  hold,
  demand,
  now,
  roomAt
}: {
  cut: { turnItemId: string; resetsAt: number; turnEndedAt?: number } & SwitchReset &
    Pick<NativeChatUsageLimitCut, 'window'>
  movedCut: boolean
  awaitingRoom: boolean
  relaunched: boolean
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
    hold.heldUntil = hold.spentSeenAt = hold.refreshedFor = undefined
    hold.unknownWindows = hold.resolvedWindows = hold.bootstrapSince = undefined
  }
  hold.demand = dk ?? hold.demand
  const hasUnknown = () => (hold.unknownWindows?.size ?? 0) > 0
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
    (hasUnknown() && hold.spentSeenAt) || cut.resetsAt,
    typeof covering === 'number' ? covering : cut.resetsAt
  )
  const spentUntil = spent(currentReading)
  const authoritative = reading?.status === 'ok' && reading.usageMetadata?.source !== 'live-session'
  const canMoveHold =
    Boolean(account && reading) &&
    (movedCut || relaunched) &&
    now - cut.resetsAt <= NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS
  const canFreshFold =
    Boolean(account && reading) &&
    fresh(movedCut ? (cut.turnEndedAt ?? Number.NEGATIVE_INFINITY) : cut.resetsAt) &&
    now - anchor <= NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS
  // A spent reading always holds a still-recoverable moved or relaunched cut, even when older than
  // its turn. Live-session readings only hold to a named reset and never latch or clear unknown.
  if (canMoveHold && !authoritative && reading && typeof spentUntil === 'number') {
    hold.heldUntil = Math.max(hold.heldUntil ?? spentUntil, spentUntil)
    hold.spentSeenAt = Math.max(hold.spentSeenAt ?? reading.updatedAt, reading.updatedAt)
  } else if (authoritative && reading && currentReading && (canMoveHold || canFreshFold)) {
    const prevSpentSeenAt = hold.spentSeenAt
    if (canFreshFold && typeof covering === 'number') {
      hold.heldUntil = Math.max(hold.heldUntil ?? covering, covering)
    }
    const { sawSpent, clearedUnknown } = foldAuthoritativeReading(
      hold,
      reading,
      currentReading,
      demand
    )
    if (sawSpent) {
      hold.spentSeenAt = Math.max(hold.spentSeenAt ?? reading.updatedAt, reading.updatedAt)
    } else if (
      canFreshFold &&
      !hasUnknown() &&
      !(typeof covering === 'number' && covering > reading.updatedAt) &&
      !demandEval.hasOnlyElapsedDemandWindows(reading, currentReading, demand) &&
      fresh(cut.resetsAt) &&
      reading.updatedAt > (prevSpentSeenAt ?? Number.NEGATIVE_INFINITY) &&
      (clearedUnknown || (hold.heldUntil ?? Number.NEGATIVE_INFINITY) > reading.updatedAt)
    ) {
      hold.heldUntil = reading.updatedAt
    }
  }
  // A plan upgrade frees the same account's window while its reset stays the same.
  const sameAccountRoom =
    !movedCut &&
    cut.turnEndedAt !== undefined &&
    currentReading &&
    currentReading.updatedAt >
      Math.max(cut.turnEndedAt, hold.spentSeenAt ?? Number.NEGATIVE_INFINITY) &&
    stoppingWindowRecovered(cut, currentReading)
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
    hold.unknownWindows?.clear()
  }
  const heldTo = Math.max(
    cut.resetsAt,
    hold.heldUntil ?? cut.resetsAt,
    (hasUnknown() && hold.spentSeenAt) || cut.resetsAt
  )
  const roomReleases = room !== undefined && !hasUnknown() && (awaitingRoom || room < heldTo)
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
    unknownReset: hasUnknown(),
    awaitingReading:
      (account ? !fresh(resetsAt) : scope?.bootstrap !== undefined) &&
      now >= waitFrom &&
      now < waitFrom + READING_WAIT_MS,
    awaitingRoom: awaitingRoom && room === undefined,
    releasedByRoom
  }
}

export function isAccountHoldReady({
  hold,
  record,
  scope,
  now,
  notBefore,
  movedFree
}: {
  hold: UsageLimitAccountVerdict
  record: UsageLimitAccountHold | undefined
  scope: UsageLimitAccountScope | undefined
  now: number
  notBefore: number
  movedFree: boolean
}): boolean {
  if (hold.awaitingRoom || hold.unknownReset) {
    if (hold.unknownReset) {
      scope?.account?.refresh(UNKNOWN_RESET_ASK_MS)
    }
    return false
  }
  const waitUntil = hold.resetsAt + (hold.releasedByRoom || movedFree ? 0 : GRACE_MS)
  if (now < Math.max(waitUntil, notBefore)) {
    return false
  }
  if (movedFree) {
    return true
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
  return !hold.awaitingReading
}
