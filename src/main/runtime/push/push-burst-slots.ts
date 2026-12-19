import {
  isNotificationCooldownActive,
  reserveNotificationCooldown
} from '../../../shared/notifications/notification-burst-cooldown'
import {
  NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS,
  type NotificationPushCoverageRequest
} from '../../../shared/rpc-contract/notifications/notifications-params'

// Keyed news is announced once by its producer, so only its own repeat may collapse it.
export function pushBurstSubject(event: { attentionKey?: string; worktreeId?: string }): string {
  return event.attentionKey ?? event.worktreeId ?? 'global'
}

function slotKey(holder: string, subject: string): string {
  return JSON.stringify([holder, subject])
}

const digestHolder = (tokenDigest: string): string => `digest:${tokenDigest}`

/** Room for a host's 2 s send retry after a fast failure; the asker adds network headroom on top. */
export const PUSH_COVERAGE_ANSWER_BUDGET_MS = 3_000

const MAX_FORWARDED_CLAIMS = NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS * 4

/** A phone's re-paired rows share its token digest, so they share one slot; a legacy row holds its own. */
export function pushBurstHolder(deviceId: string, tokenDigest: string | undefined): string {
  return tokenDigest === undefined ? `device:${deviceId}` : digestHolder(tokenDigest)
}

/** How a mirroring host reads a mirrored session's execution host's burst slots. */
export type ExecutionHostPushCoverage = {
  /** Token digests of phones the execution host already pushed; empty when it can't say. */
  ask: (
    executionHost: string,
    request: NotificationPushCoverageRequest
  ) => Promise<ReadonlySet<string>>
}

type SlotDevice = { pushRegistration?: { tokenDigest?: string } }

/** One push per phone and subject per cooldown, whichever host's push the gateway took first. */
export class PushBurstSlots {
  private readonly reservedAt = new Map<string, number>()
  // Per held slot: the token digest of the phone registration the gateway took its push for.
  private readonly deliveries = new Map<string, Promise<string | undefined>>()
  // Per (phone digest, subject): timestamp of the mirroring desktop elected to forward a turn.
  private readonly forwardedClaims = new Map<string, number>()

  isReserved(holder: string, subject: string, at: number): boolean {
    return isNotificationCooldownActive(this.reservedAt.get(slotKey(holder, subject)), at)
  }

  /** The slot this push holds for a pushBurstHolder key, or null while an earlier push holds it. */
  reserve(holder: string, subject: string, at: number): string | null {
    const slot = slotKey(holder, subject)
    if (!reserveNotificationCooldown(this.reservedAt, slot, at)) {
      return null
    }
    this.deliveries.delete(slot)
    // Bounded by the cooldown map, which forgets expired slots.
    for (const key of this.deliveries.keys()) {
      if (!this.reservedAt.has(key)) {
        this.deliveries.delete(key)
      }
    }
    return slot
  }

  recordDelivery(slot: string, deliveredDigest: Promise<string | undefined>): void {
    this.deliveries.set(slot, deliveredDigest)
  }

  private claimForwarding(slot: string, at: number): boolean {
    if (isNotificationCooldownActive(this.forwardedClaims.get(slot), at)) {
      return false
    }
    this.forwardedClaims.delete(slot)
    this.forwardedClaims.set(slot, at)
    if (this.forwardedClaims.size > MAX_FORWARDED_CLAIMS) {
      for (const [key, ts] of this.forwardedClaims) {
        if (!isNotificationCooldownActive(ts, at)) {
          this.forwardedClaims.delete(key)
        }
      }
      while (this.forwardedClaims.size > MAX_FORWARDED_CLAIMS) {
        const oldest = this.forwardedClaims.keys().next()
        if (oldest.done) {
          break
        }
        this.forwardedClaims.delete(oldest.value)
      }
    }
    return true
  }

  /** Of the asked phones, those already pushed by this host or claimed by another mirroring desktop. */
  async coveredDigests(
    devices: readonly SlotDevice[],
    request: NotificationPushCoverageRequest,
    now: number,
    readNow: () => number = () => now
  ): Promise<string[]> {
    const registered = new Set(
      devices.flatMap(({ pushRegistration }) => pushRegistration?.tokenDigest ?? [])
    )
    const asked = [...new Set(request.tokenDigests)]
    const entries = asked.map((digest) => {
      const slot = slotKey(digestHolder(digest), request.subject)
      const at = registered.has(digest) ? this.reservedAt.get(slot) : undefined
      const held = isNotificationCooldownActive(at, now)
      const delivery = held ? this.deliveries.get(slot) : undefined
      return { digest, slot, delivery }
    })
    const hasPendingDelivery = entries.some(({ delivery }) => delivery !== undefined)
    if (!hasPendingDelivery) {
      return entries.flatMap(({ digest, slot }) =>
        this.claimForwarding(slot, now) ? [] : [digest]
      )
    }
    // Answer before the asker gives up, so one stalled retry doesn't cost the other phones their coverage.
    let answerNow = (): void => {}
    const late = new Promise<undefined>((resolve) => {
      answerNow = () => resolve(undefined)
    })
    const timer = setTimeout(answerNow, PUSH_COVERAGE_ANSWER_BUDGET_MS)
    timer.unref?.()
    try {
      const answers = entries.map(async ({ digest, slot, delivery }) => {
        if (delivery !== undefined && (await Promise.race([delivery, late])) === digest) {
          return [digest]
        }
        return this.claimForwarding(slot, readNow()) ? [] : [digest]
      })
      return (await Promise.all(answers)).flat()
    } finally {
      clearTimeout(timer)
    }
  }
}
