import * as demandEval from '../../../../shared/agent-accounts/next-account-in-order'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { checkCodexRefill } from './structured-agent-session-usage-limit-codex-refill'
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
  unknownReset?: boolean
  spentSeenAt?: number
  refill?: ProviderRateLimits
  refreshedFor?: number
  bootstrapSince?: { reset: number; at: number }
}

const GRACE_MS = 15_000
const READING_WAIT_MS = 120_000
const UNKNOWN_RESET_ASK_MS = 10 * 60_000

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
  cut: NativeChatUsageLimitCut & { resetsAt: number } & SwitchReset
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
    hold.heldUntil = hold.unknownReset = hold.spentSeenAt = hold.refreshedFor = undefined
    hold.bootstrapSince = undefined
    hold.refill = undefined
  }
  hold.demand = dk ?? hold.demand
  const account = scope?.account
  const reading = account?.read()
  const refill =
    !movedCut &&
    !relaunched &&
    !cut.resetFromSwitch &&
    demand?.provider === 'codex' &&
    demand.scope === 'all' &&
    scope?.codexRefill &&
    !hold.unknownReset &&
    !hold.heldUntil &&
    now < cut.resetsAt
      ? checkCodexRefill(cut, scope.codexRefill, hold, reading, now)
      : undefined
  if (refill === 'recovered' && reading && scope?.codexRefill) {
    const refillSource = scope.codexRefill
    return {
      refillSource,
      verifyCodexRefill: refillSource.matchesLogin,
      dispatchRefill: (at) =>
        at < cut.resetsAt &&
        checkCodexRefill(cut, refillSource, hold, account?.read(), at) === 'recovered',
      resetsAt: reading.updatedAt,
      unknownReset: false,
      awaitingReading: false,
      awaitingRoom: false,
      releasedByRoom: true
    }
  }
  const fresh = (since: number) =>
    reading?.status === 'ok' &&
    reading.usageMetadata?.source !== 'live-session' &&
    reading.updatedAt >= since
  const spent = (at?: number) =>
    account && reading && demandEval.demandReadingSpentUntil(reading, demand, at)
  const covering = fresh(cut.resetsAt) && spent(cut.resetsAt)
  const anchor = Math.max(
    cut.resetsAt,
    hold.heldUntil ?? cut.resetsAt,
    (hold.unknownReset && hold.spentSeenAt) || cut.resetsAt,
    typeof covering === 'number' ? covering : cut.resetsAt
  )
  const spentUntil = spent()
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
        hold.heldUntil = Math.max(hold.heldUntil ?? spentUntil, spentUntil)
      }
      hold.spentSeenAt = Math.max(hold.spentSeenAt ?? reading.updatedAt, reading.updatedAt)
    } else if (
      fresh(cut.resetsAt) &&
      reading.updatedAt > (hold.spentSeenAt ?? Number.NEGATIVE_INFINITY)
    ) {
      if (hold.unknownReset || (hold.heldUntil ?? Number.NEGATIVE_INFINITY) > reading.updatedAt) {
        hold.heldUntil = reading.updatedAt
      }
      hold.unknownReset = false
    }
  }
  // Room too old to schedule from never replaces the reset; the normal reading wait asks again.
  const room =
    !relaunched &&
    movedCut &&
    reading &&
    fresh(cut.turnEndedAt ?? Number.NEGATIVE_INFINITY) &&
    now - reading.updatedAt <= NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS &&
    demandEval.demandReadingShowsRoom(reading, demand)
      ? reading.updatedAt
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
    ...(refill === 'waiting' && { checkCodexRefill: true })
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
  if (hold.checkCodexRefill && now >= notBefore) {
    scope?.codexRefill?.refresh()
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
