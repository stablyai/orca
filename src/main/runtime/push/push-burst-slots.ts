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
// Stay below the mirroring desktop's 4 s RPC timeout so a slow batch never drops already-queued devices.
const DEFAULT_COVERAGE_WAIT_MS = 3_500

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

type SlotState = {
  readonly key: string
  readonly at: number
  // Per held slot: the token digest of the phone registration the gateway took its push for.
  delivery: Promise<string | undefined> | undefined
}

type PendingDelivery = {
  readonly at: number
  readonly delivery: Promise<string | undefined>
}

/** Opaque handle for one burst-slot reservation, so stale completions cannot alter a newer turn. */
export type PushBurstSlot = Readonly<{ key: string }>

/** One push per phone and subject per cooldown, whichever host's push the gateway took first. */
export class PushBurstSlots {
  private readonly reservedAt = new Map<string, number>()
  private readonly states = new Map<string, SlotState>()
  // Unsettled deliveries survive 50-key cooldown LRU eviction and remove themselves once settled.
  private readonly inFlight = new Map<string, PendingDelivery>()

  /** The slot this push holds for a pushBurstHolder key, or null while an earlier push holds it. */
  reserve(holder: string, subject: string, at: number): PushBurstSlot | null {
    const key = slotKey(holder, subject)
    if (!reserveNotificationCooldown(this.reservedAt, key, at)) {
      return null
    }
    const state: SlotState = { key, at, delivery: undefined }
    this.states.set(key, state)
    this.inFlight.delete(key)
    // Bounded by the cooldown map, which forgets expired slots.
    for (const existing of this.states.keys()) {
      if (!this.reservedAt.has(existing)) {
        this.states.delete(existing)
      }
    }
    return state
  }

  recordDelivery(slot: PushBurstSlot, deliveredDigest: Promise<string | undefined>): void {
    const current = this.states.get(slot.key)
    if (current !== slot) {
      return
    }
    current.delivery = deliveredDigest
    const pending: PendingDelivery = { at: current.at, delivery: deliveredDigest }
    this.inFlight.set(slot.key, pending)
    const cleanup = (): void => {
      if (this.inFlight.get(slot.key) === pending) {
        this.inFlight.delete(slot.key)
      }
    }
    void deliveredDigest.then(cleanup, cleanup)
  }

  /** Of the asked phones, those a push the gateway took holds the subject's slot for. */
  async coveredDigests(
    devices: readonly SlotDevice[],
    request: NotificationPushCoverageRequest,
    now: number,
    waitBudgetMs = DEFAULT_COVERAGE_WAIT_MS
  ): Promise<string[]> {
    const registered = new Set(
      devices.flatMap(({ pushRegistration }) => pushRegistration?.tokenDigest ?? [])
    )
    const asked = [...new Set(request.tokenDigests)].filter((digest) => registered.has(digest))
    const covered = new Set<string>()
    const pending: Promise<void>[] = []
    for (const digest of asked) {
      const key = slotKey(digestHolder(digest), request.subject)
      const state = this.states.get(key)
      const inFlight = this.inFlight.get(key)
      const delivery =
        state && isNotificationCooldownActive(this.reservedAt.get(key), now)
          ? state.delivery
          : inFlight && isNotificationCooldownActive(inFlight.at, now)
            ? inFlight.delivery
            : undefined
      if (delivery === undefined) {
        continue
      }
      pending.push(
        delivery.then(
          (delivered) => {
            if (delivered === digest) {
              covered.add(digest)
            }
          },
          () => undefined
        )
      )
    }
    if (pending.length === 0) {
      return []
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        Promise.all(pending),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, waitBudgetMs)
          timer.unref?.()
        })
      ])
    } finally {
      clearTimeout(timer)
    }
    return asked.filter((digest) => covered.has(digest))
  }
}
