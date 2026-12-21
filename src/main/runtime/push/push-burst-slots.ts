import {
  isNotificationCooldownActive,
  reserveNotificationCooldown
} from '../../../shared/notifications/notification-burst-cooldown'
import type { NotificationPushCoverageRequest } from '../../../shared/rpc-contract/notifications/notifications-params'

// Keyed news is announced once by its producer, so only its own repeat may collapse it.
export function pushBurstSubject(event: { attentionKey?: string; worktreeId?: string }): string {
  return event.attentionKey ?? event.worktreeId ?? 'global'
}

function slotKey(holder: string, subject: string): string {
  return JSON.stringify([holder, subject])
}

const digestHolder = (tokenDigest: string): string => `digest:${tokenDigest}`

// Beyond the cooldown, one delivered push per slot survives for late mirroring desktops.
const MAX_DELIVERED = 128

/** Room for a host's 2 s send retry after a fast failure; the asker adds network headroom on top. */
export const PUSH_COVERAGE_ANSWER_BUDGET_MS = 3_000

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
  // Beyond the cooldown, the delivered push per slot: which alert it was and when its slot was
  // reserved. Late mirroring desktops still see that alert; a later alert of the same subject
  // stays uncovered and a clock step backwards still releases the record.
  private readonly delivered = new Map<string, { alertKey: string; reservedAt: number }>()

  /** The slot this push holds for a pushBurstHolder key, or null while an earlier push holds it. */
  reserve(holder: string, subject: string, at: number): string | null {
    const slot = slotKey(holder, subject)
    if (!reserveNotificationCooldown(this.reservedAt, slot, at)) {
      return null
    }
    this.deliveries.delete(slot)
    this.delivered.delete(slot)
    // Bounded by the cooldown map, which forgets expired slots.
    for (const key of this.deliveries.keys()) {
      if (!this.reservedAt.has(key)) {
        this.deliveries.delete(key)
      }
    }
    return slot
  }

  recordDelivery(
    slot: string,
    deliveredDigest: Promise<string | undefined>,
    alertKey?: string
  ): void {
    // Bind the completion to its reservation: a push that lost its slot to a newer reservation
    // must not write the record the newer push will answer from.
    const generation = this.reservedAt.get(slot)
    if (generation === undefined) {
      return
    }
    this.deliveries.set(slot, deliveredDigest)
    void deliveredDigest.then(
      (digest) => {
        // An unidentified alert keeps coverage only inside the cooldown: retention without an
        // identity would hide later alerts of the same subject from mirroring desktops.
        if (
          digest === undefined ||
          alertKey === undefined ||
          this.reservedAt.get(slot) !== generation
        ) {
          return
        }
        this.delivered.delete(slot)
        if (this.delivered.size >= MAX_DELIVERED) {
          const oldest = this.delivered.keys().next().value
          if (oldest !== undefined) {
            this.delivered.delete(oldest)
          }
        }
        this.delivered.set(slot, { alertKey, reservedAt: generation })
      },
      () => {}
    )
  }

  /** Of the asked phones, those a push the gateway took holds the subject's slot for. */
  async coveredDigests(
    devices: readonly SlotDevice[],
    request: NotificationPushCoverageRequest,
    now: number
  ): Promise<string[]> {
    const registered = new Set(
      devices.flatMap(({ pushRegistration }) => pushRegistration?.tokenDigest ?? [])
    )
    const asked = [...new Set(request.tokenDigests)].filter((digest) => registered.has(digest))
    // Answer before the asker gives up, so one stalled retry doesn't cost the other phones their coverage.
    let answerNow = (): void => {}
    const late = new Promise<undefined>((resolve) => {
      answerNow = () => resolve(undefined)
    })
    const timer = setTimeout(answerNow, PUSH_COVERAGE_ANSWER_BUDGET_MS)
    timer.unref?.()
    try {
      const answers = asked.map(async (digest) => {
        const slot = slotKey(digestHolder(digest), request.subject)
        const reserved = this.reservedAt.get(slot)
        const deliveredRecord = this.delivered.get(slot)
        // Two-sided like the cooldown itself: a backwards clock step past the reservation
        // releases both the held slot and any retained record.
        const releasedByClock =
          reserved !== undefined
            ? now < reserved
            : deliveredRecord !== undefined && now < deliveredRecord.reservedAt
        if (releasedByClock) {
          return []
        }
        if (isNotificationCooldownActive(reserved, now)) {
          // Inside the cooldown: the held slot answers for whichever push it took.
          return (await Promise.race([
            this.deliveries.get(slot) ?? Promise.resolve(undefined),
            late
          ])) === digest
            ? [digest]
            : []
        }
        // Past the cooldown: only the alert the retained push was taken for stays covered.
        return request.alertKey !== undefined && deliveredRecord?.alertKey === request.alertKey
          ? [digest]
          : []
      })
      return (await Promise.all(answers)).flat()
    } finally {
      clearTimeout(timer)
    }
  }
}
