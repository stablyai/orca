import * as codec from '#shared/agent-accounts/account-cooldown-codec'
import * as order from '#shared/agent-accounts/next-account-in-order'
import type { OrderedAccountProvider } from '#shared/agent-accounts/provider-account-order'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  DEFAULT_ACCOUNT_COOLDOWN_MS,
  cooldownBucketWindow,
  showsRoomAfter
} from '#shared/settings/account-fallback-cooldowns'
import type { AutomaticAccountSwitchCooldownRoom as CooldownRoom } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import type { NextHostAccountResolution } from './next-account-resolution'
import type { LoginCheck } from './next-account-sign-in'

export type SkippedAccountCandidate = {
  id: string
  reason:
    | 'paused'
    | 'notSignedIn'
    | 'coolingDown'
    | 'couldNotCheck'
    | 'historyBlocked'
    | 'missingModel'
  /** Set on `coolingDown`, whose login has not been checked yet. */
  checkLogin?: LoginCheck
}

export type CoolingDownCandidate = {
  payers: readonly (codec.CooldownPayer | undefined)[]
  reading: ProviderRateLimits | null
}

const contradicts = (r: ProviderRateLimits, b: string, u: number, now: number) => {
  const w = b === 'all' ? undefined : cooldownBucketWindow(r, b)
  const at = w?.resetsAt ?? Number.NaN
  return Boolean(w && w.usedPercent < 100 && Number.isFinite(at) && at > Math.max(now, u + 600_000))
}

export function classifyCooldownSkipRoom(
  provider: OrderedAccountProvider,
  demand: order.AccountQuotaDemand,
  candidates: readonly CoolingDownCandidate[],
  cooldownIndex: codec.ProviderCooldownIndex,
  fallbackCooldowns: Readonly<Record<string, number>> | undefined,
  now: number
): CooldownRoom {
  let room: CooldownRoom = 'other'
  for (const { payers, reading } of candidates) {
    const md = reading?.usageMetadata
    const ok =
      reading?.status === 'ok' &&
      reading.provider === provider &&
      Boolean(md?.readingAccount) &&
      !md?.hydrated &&
      md?.source !== 'live-session'
    const status = ok
      ? order.evaluatePayerDemand(demand, reading, now, { staleMs: Infinity }).status
      : 'spent'
    if (!ok || status === 'spent') {
      continue
    }
    const raw = payers.flatMap((p) =>
      p ? (cooldownIndex.get(codec.cooldownPayerMapKey(p)) ?? []) : []
    )
    const applicable = raw.filter(
      (m) => m.until > now && order.bucketAppliesToDemand(provider, m.bucket, demand)
    )
    if (
      applicable.some(
        (m) =>
          fallbackCooldowns?.[m.key] === m.until &&
          !showsRoomAfter(reading, m.until - DEFAULT_ACCOUNT_COOLDOWN_MS, now, m.bucket)
      )
    ) {
      continue
    }
    const marks = applicable.filter((m) => fallbackCooldowns?.[m.key] !== m.until)
    if (marks.length && marks.every((m) => contradicts(reading, m.bucket, m.until, now))) {
      return 'later_cycle'
    }
    if (provider === 'codex' && status === 'room' && marks.some((m) => m.bucket === 'all')) {
      room = 'unnamed_mark'
    }
  }
  return room
}

/** The last no-account result logged per provider, so a repeated pass logs it once. */
const logged = new Map<OrderedAccountProvider, string>()

/** Logs why each later account was passed over when none can take over: the reason shown to the
 *  person names only one of them. */
export function logNoAccountOnce(
  provider: OrderedAccountProvider,
  next: NextHostAccountResolution
): NextHostAccountResolution {
  if (!('reason' in next)) {
    logged.delete(provider)
    return next
  }
  const skips = JSON.stringify([next.reason, next.skipped ?? []])
  if (logged.get(provider) !== skips) {
    logged.set(provider, skips)
    console.warn(`[accounts] No ${provider} account to switch to:`, skips)
  }
  return next
}
