import {
  isNotificationCooldownActive,
  reserveNotificationCooldown
} from '../../../shared/notifications/notification-burst-cooldown'
import {
  NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS,
  type NotificationPushCoverageRequest
} from '../../../shared/rpc-contract/notifications/notifications-params'
import type { MobileNotificationDispatchEvent } from './notifications/runtime-mobile-notification-controller'

// Keyed news is announced once by its producer, so only its own repeat may collapse it.
export function pushBurstSubject(event: { attentionKey?: string; worktreeId?: string }): string {
  return event.attentionKey ?? event.worktreeId ?? 'global'
}

// Pane keys are already host-relative here. Desktop dismissal ids still refer to the mirror.
export function pushAlertId(
  event: Pick<
    MobileNotificationDispatchEvent,
    'paneKey' | 'agentState' | 'agentAttentionAt' | 'attentionKey'
  >
): string | undefined {
  if (event.attentionKey) {
    return event.attentionKey.length <= NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS
      ? event.attentionKey
      : undefined
  }
  const { paneKey, agentState, agentAttentionAt } = event
  if (
    !paneKey ||
    !agentState ||
    !Number.isSafeInteger(agentAttentionAt) ||
    paneKey.length > NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS
  ) {
    return
  }
  const id = `${agentState}:${agentAttentionAt}:${paneKey}`
  return id.length <= NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS ? id : undefined
}

function slotKey(holder: string, subject: string): string {
  return JSON.stringify([holder, subject])
}

const digestHolder = (tokenDigest: string): string => `digest:${tokenDigest}`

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

type PushReceipt = { digest: string | undefined; expiresAt: number }

type SlotDevice = { pushRegistration?: { tokenDigest?: string } }

/** One push per phone and subject per cooldown, whichever host's push the gateway took first. */
export class PushBurstSlots {
  private readonly reservedAt = new Map<string, number>()
  private readonly deliveries = new Map<
    string,
    { receipt: Promise<PushReceipt | undefined>; alertId?: string }
  >()

  /** The slot this push holds for a pushBurstHolder key, or null while an earlier push holds it. */
  reserve(holder: string, subject: string, at: number): string | null {
    const slot = slotKey(holder, subject)
    if (!reserveNotificationCooldown(this.reservedAt, slot, at)) {
      return null
    }
    this.deliveries.delete(slot)
    // Keep delivery records within the cooldown map's capacity.
    for (const key of this.deliveries.keys()) {
      if (!this.reservedAt.has(key)) {
        this.deliveries.delete(key)
      }
    }
    return slot
  }

  recordDelivery(slot: string, receipt: Promise<PushReceipt | undefined>, alertId?: string): void {
    this.deliveries.set(slot, { receipt, alertId })
  }

  /** Of the asked phones, those a push the gateway took holds the subject's slot for. */
  async coveredDigests(
    devices: readonly SlotDevice[],
    request: NotificationPushCoverageRequest,
    now: () => number = Date.now
  ): Promise<string[]> {
    const askedAt = now()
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
        const at = this.reservedAt.get(slot)
        const delivery = this.deliveries.get(slot)
        if (!delivery || at === undefined) {
          return
        }
        // A late mirror may reuse this slot only for the very same alert.
        const held = isNotificationCooldownActive(at, askedAt)
        if (!held && (askedAt < at || !request.alertId || request.alertId !== delivery.alertId)) {
          return
        }
        const receipt = await Promise.race([delivery.receipt, late])
        return receipt?.digest === digest
          ? { digest, held, expiresAt: receipt.expiresAt }
          : undefined
      })
      const receipts = await Promise.all(answers)
      // Another phone's retry can outlast an earlier receipt.
      const answeredAt = now()
      return receipts.flatMap((receipt) =>
        receipt && (receipt.held || (answeredAt >= askedAt && answeredAt < receipt.expiresAt))
          ? [receipt.digest]
          : []
      )
    } finally {
      clearTimeout(timer)
    }
  }
}
