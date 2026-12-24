import * as codec from '../../../shared/agent-accounts/account-cooldown-codec'
import * as order from '../../../shared/agent-accounts/next-account-in-order'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { cooldownBucketWindow } from '../../../shared/settings/account-fallback-cooldowns'
import type { AutomaticAccountSwitchCooldownRoom as CooldownRoom } from '../../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import type { NextHostAccountResolution } from './next-account-resolution'

export type SkippedAccountCandidate = {
  id: string
  reason: 'paused' | 'notSignedIn' | 'coolingDown' | 'couldNotCheck' | 'historyBlocked'
}

const ROOM_PRI = { other: 0, unnamed_mark: 1, later_cycle: 2 } as const

export function mergeCooldownSkipRoom(
  cur: CooldownRoom | undefined,
  p: OrderedAccountProvider,
  d: order.AccountQuotaDemand,
  ps: readonly (codec.CooldownPayer | undefined)[],
  idx: codec.ProviderCooldownIndex,
  fb: Readonly<Record<string, number>> | undefined,
  r: ProviderRateLimits | null,
  now: number
): CooldownRoom {
  const okR = r?.status === 'ok' && r.provider === p && r.usageMetadata?.source !== 'live-session'
  let room: CooldownRoom = 'other'
  for (const x of ps) {
    for (const m of x ? (idx.get(codec.cooldownPayerMapKey(x)) ?? []) : []) {
      if (
        m.until <= now ||
        fb?.[m.key] === m.until ||
        !order.bucketAppliesToDemand(p, m.bucket, d)
      ) {
        continue
      }
      if (m.bucket === 'all') {
        room = p === 'codex' && room === 'other' ? 'unnamed_mark' : room
        continue
      }
      const w = okR ? cooldownBucketWindow(r, m.bucket) : undefined
      if (
        w &&
        w.usedPercent < 100 &&
        w.resetsAt !== null &&
        Number.isFinite(w.resetsAt) &&
        w.resetsAt > Math.max(now, m.until + 600_000)
      ) {
        return 'later_cycle'
      }
    }
  }
  return !cur || ROOM_PRI[room] > ROOM_PRI[cur] ? room : cur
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
