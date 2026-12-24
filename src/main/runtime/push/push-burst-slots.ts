import {
  isNotificationCooldownActive,
  reserveNotificationCooldown
} from '../../../shared/notifications/notification-burst-cooldown'
import {
  NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS,
  NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS,
  type PushCoverageRequest,
  type PushCoverageResult
} from '../../../shared/rpc-contract/notifications/notifications-params'
import {
  livePushTargets,
  type PushDispatcherRegistry,
  type PushTarget
} from './push-target-registry'
import { allowsMobilePushDelivery } from '../../../shared/notifications/mobile-push-alert'
import type { MobileNotificationDispatchEvent } from './notifications/runtime-mobile-notification-controller'

// Keyed news is announced once by its producer, so only its own repeat may collapse it.
export function pushBurstSubject(event: { attentionKey?: string; worktreeId?: string }): string {
  return event.attentionKey ?? event.worktreeId ?? 'global'
}

// Pane keys are already host-relative here. Desktop dismissal ids still refer to the mirror.
export function pushAlertId(
  event: Pick<
    MobileNotificationDispatchEvent,
    'paneKey' | 'agentState' | 'agentTurnId' | 'attentionKey'
  >
): string | undefined {
  if (event.attentionKey) {
    return event.attentionKey.length <= NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS
      ? event.attentionKey
      : undefined
  }
  const { paneKey, agentState, agentTurnId } = event
  if (
    !paneKey ||
    !agentState ||
    !agentTurnId ||
    paneKey.length > NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS
  ) {
    return
  }
  const id = `${agentState}:${agentTurnId}:${paneKey}`
  return id.length <= NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS ? id : undefined
}

function slotKey(holder: string, subject: string): string {
  return JSON.stringify([holder, subject])
}

const digestHolder = (tokenDigest: string): string => `digest:${tokenDigest}`

/** Room for a host's 2 s send retry after a fast failure; the asker adds network headroom on top. */
export const PUSH_COVERAGE_ANSWER_BUDGET_MS = 3_000
export const PUSH_COVERAGE_TIMEOUT_MS = PUSH_COVERAGE_ANSWER_BUDGET_MS + 1_500

/** A phone's re-paired rows share its token digest, so they share one slot; a legacy row holds its own. */
export function pushBurstHolder(deviceId: string, tokenDigest: string | undefined): string {
  return tokenDigest === undefined ? `device:${deviceId}` : digestHolder(tokenDigest)
}

/** How a mirroring host reads a mirrored session's execution host's burst slots. */
export type ExecutionHostPushCoverage = {
  /** Inside the burst, skip the phone. Later, forward a receipt for the gateway to check. */
  ask: (executionHost: string, request: PushCoverageRequest) => Promise<MirrorCoverage | undefined>
}

export type MirrorCoverage = {
  digests: ReadonlySet<string>
  receipts: ReadonlyMap<string, string>
}

/** Only a mirrored session needs its execution host's verdict. Other sends stay synchronous. */
export function mirrorCoverage(
  registry: Pick<PushDispatcherRegistry, 'listDevices'>,
  event: MobileNotificationDispatchEvent,
  coverage: ExecutionHostPushCoverage
): Promise<MirrorCoverage | undefined> | undefined {
  if (!event.executionHost) {
    return
  }
  const tokenDigests: string[] = []
  for (const { registration } of livePushTargets(registry.listDevices(), Date.now())) {
    if (!registration.tokenDigest || !allowsMobilePushDelivery(registration.filter, event)) {
      continue
    }
    tokenDigests.push(registration.tokenDigest)
    if (tokenDigests.length === NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS) {
      break
    }
  }
  if (!tokenDigests.length) {
    return
  }
  return coverage
    .ask(event.executionHost, {
      tokenDigests,
      subject: pushBurstSubject(event),
      alertId: pushAlertId(event)
    })
    .catch((error: unknown) => {
      console.warn('[push] Could not ask the execution host which phones it pushes:', error)
      return undefined
    })
}

// A busy host can evict all five-second slots while its first mirror wakes. Bound receipts separately.
const MAX_PUSH_DELIVERIES = 256

type QueuedPush = { digest: string; registrationId: string; receiptId?: string }

export class PushBurstSlots {
  private readonly reservedAt = new Map<string, number>()
  private readonly deliveries = new Map<
    string,
    { queued: Promise<QueuedPush | undefined>; alertId?: string; recordedAt: number }
  >()

  constructor(private readonly now: () => number = Date.now) {}

  reserveTargets(
    registry: PushDispatcherRegistry,
    event: MobileNotificationDispatchEvent,
    covered?: MirrorCoverage
  ): PushTarget[] {
    return livePushTargets(registry.listDevices(), Date.now()).flatMap((target) => {
      const { deviceId, registration } = target
      if (
        !allowsMobilePushDelivery(registration.filter, event) ||
        (registration.tokenDigest !== undefined && covered?.digests.has(registration.tokenDigest))
      ) {
        return []
      }
      if (event.emittedAt === undefined) {
        return [target]
      }
      const holder = pushBurstHolder(deviceId, registration.tokenDigest)
      const slot = this.reserve(holder, pushBurstSubject(event), event.emittedAt)
      return slot ? [{ ...target, slot }] : []
    })
  }

  /** The slot this push holds for a pushBurstHolder key, or null while an earlier push holds it. */
  reserve(holder: string, subject: string, at: number): string | null {
    const slot = slotKey(holder, subject)
    if (!reserveNotificationCooldown(this.reservedAt, slot, at)) {
      return null
    }
    this.deliveries.delete(slot)
    return slot
  }

  recordDelivery(slot: string, queued: Promise<QueuedPush | undefined>, alertId?: string): void {
    this.deliveries.set(slot, { queued, alertId, recordedAt: this.now() })
    if (this.deliveries.size > MAX_PUSH_DELIVERIES) {
      const oldest = this.deliveries.keys().next()
      if (!oldest.done) {
        this.deliveries.delete(oldest.value)
      }
    }
  }

  async coveredDigests(
    registry: Pick<PushDispatcherRegistry, 'listDevices'>,
    request: PushCoverageRequest
  ): Promise<PushCoverageResult> {
    const askedAt = this.now()
    // A stalled retry must not cost the other phones their coverage.
    let answerNow = (): void => {}
    const late = new Promise<undefined>((resolve) => {
      answerNow = () => resolve(undefined)
    })
    const timer = setTimeout(answerNow, PUSH_COVERAGE_ANSWER_BUDGET_MS)
    timer.unref?.()
    try {
      const answers = await Promise.all(
        Array.from(new Set(request.tokenDigests), async (digest) => {
          const slot = slotKey(digestHolder(digest), request.subject)
          const at = this.reservedAt.get(slot)
          const delivery = this.deliveries.get(slot)
          if (!delivery) {
            return
          }
          const held = isNotificationCooldownActive(at, askedAt)
          const sameAlert = !!request.alertId && request.alertId === delivery.alertId
          if (!held && (askedAt < delivery.recordedAt || !sameAlert)) {
            return
          }
          const queued = await Promise.race([delivery.queued, late])
          return queued?.digest === digest ? { queued, at, held, sameAlert } : undefined
        })
      )
      // A different phone's retry can outlast both a pairing and the burst.
      const registered = new Map(
        registry
          .listDevices()
          .map(({ pushRegistration: reg }) => [reg?.registrationId, reg?.tokenDigest])
      )
      const now = this.now()
      const coveredTokenDigests: string[] = []
      const receipts: NonNullable<PushCoverageResult['receipts']> = []
      for (const answer of answers) {
        if (!answer || registered.get(answer.queued.registrationId) !== answer.queued.digest) {
          continue
        }
        const { queued, at, held, sameAlert } = answer
        // Legacy peers decide at ask time, even if a send retry crosses five seconds.
        if (
          held &&
          (!request.alertId || !queued.receiptId || isNotificationCooldownActive(at, now))
        ) {
          coveredTokenDigests.push(queued.digest)
        } else if (sameAlert && queued.receiptId && now >= askedAt) {
          receipts.push({ tokenDigest: queued.digest, receiptId: queued.receiptId })
        }
      }
      return { coveredTokenDigests, ...(receipts.length ? { receipts } : {}) }
    } finally {
      clearTimeout(timer)
    }
  }
}
