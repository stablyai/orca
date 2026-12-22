import {
  isNotificationCooldownActive,
  reserveNotificationCooldown
} from '../../../shared/notifications/notification-burst-cooldown'
import {
  NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS,
  NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS,
  type NotificationPushCoverageRequest
} from '../../../shared/rpc-contract/notifications/notifications-params'
import type { PushCoverageWindow } from './push-gateway-client'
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
export const PUSH_COVERAGE_TIMEOUT_MS = PUSH_COVERAGE_ANSWER_BUDGET_MS + 1_500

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

export type MirrorCoverage = { digests: ReadonlySet<string>; silentTokenDigests: string[] }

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
  const silentTokenDigests: string[] = []
  for (const { registration } of livePushTargets(registry.listDevices(), Date.now())) {
    if (!registration.tokenDigest || !allowsMobilePushDelivery(registration.filter, event)) {
      continue
    }
    tokenDigests.push(registration.tokenDigest)
    if (registration.filter.sound === false) {
      silentTokenDigests.push(registration.tokenDigest)
    }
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
      ...(silentTokenDigests.length ? { silentTokenDigests } : {}),
      subject: pushBurstSubject(event),
      alertId: pushAlertId(event)
    })
    .then((digests) => ({ digests, silentTokenDigests }))
    .catch((error: unknown) => {
      console.warn('[push] Could not ask the execution host which phones it pushes:', error)
      return undefined
    })
}

type PushReceipt = PushCoverageWindow & {
  digest: string | undefined
  registrationId: string
  version?: symbol
  silent?: boolean
}

/** One push per phone and subject per cooldown, whichever host's push the gateway took first. */
export class PushBurstSlots {
  // A timed-out upsert can complete even after a newer registration succeeds for the same device.
  private readonly uncertainTokens = new Map<string, string | null>()
  private readonly reservedAt = new Map<string, number>()
  private readonly deliveries = new Map<
    string,
    { receipt: Promise<PushReceipt | undefined>; alertId?: string; origin: number }
  >()

  constructor(private readonly now: () => number = Date.now) {}

  // Registrations serialize per device. A lost reply leaves the possible write outstanding.
  beginRegistration(
    registry: Pick<PushDispatcherRegistry, 'listDevices'>,
    deviceId: string,
    tokenDigest: string
  ): () => void {
    if (this.uncertainTokens.size) {
      const devices = new Set(registry.listDevices().map((device) => device.deviceId))
      for (const id of this.uncertainTokens.keys()) {
        if (!devices.has(id)) {
          this.uncertainTokens.delete(id)
        }
      }
    }
    const previous = this.uncertainTokens.get(deviceId)
    this.uncertainTokens.set(
      deviceId,
      previous === undefined || previous === tokenDigest ? tokenDigest : null
    )
    return () => {
      if (previous === undefined) {
        this.uncertainTokens.delete(deviceId)
      } else {
        this.uncertainTokens.set(deviceId, previous)
      }
    }
  }

  private matchesRecipient(deviceId: string, digest: string): boolean {
    const uncertain = this.uncertainTokens.get(deviceId)
    return uncertain === undefined || uncertain === digest
  }

  isCovered(
    { deviceId, registration }: PushTarget,
    covered: MirrorCoverage | undefined,
    versions: ReadonlyMap<string, symbol | null | undefined>
  ): boolean {
    const digest = registration.tokenDigest
    return (
      covered !== undefined &&
      digest !== undefined &&
      covered.digests.has(digest) &&
      // A phone can turn sound back on while its mirror waits for the host's reply.
      (registration.filter.sound === false || !covered.silentTokenDigests.includes(digest)) &&
      versions.get(registration.registrationId) !== null &&
      this.matchesRecipient(deviceId, digest)
    )
  }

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
    // Anchor elapsed time per send. A later wall-clock correction cannot extend the gateway queue.
    this.deliveries.set(slot, { receipt, alertId, origin: this.now() - performance.now() })
  }

  /** Of the asked phones, those a push the gateway took holds the subject's slot for. */
  async coveredDigests(
    registry: Pick<PushDispatcherRegistry, 'listDevices'>,
    request: NotificationPushCoverageRequest,
    versions?: ReadonlyMap<string, symbol | null | undefined>
  ): Promise<string[]> {
    const askedAt = this.now()
    const registered = new Set(
      registry.listDevices().flatMap(({ pushRegistration }) => pushRegistration?.tokenDigest ?? [])
    )
    const asked = [...new Set(request.tokenDigests)].filter((digest) => registered.has(digest))
    // Keep a stalled retry within the asker's deadline.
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
        const sameAlert = !!request.alertId && request.alertId === delivery.alertId
        const held = isNotificationCooldownActive(at, askedAt)
        if (!held && (askedAt < at || !sameAlert)) {
          return
        }
        const receipt = await Promise.race([delivery.receipt, late])
        if (receipt?.digest !== digest) {
          return
        }
        // A retry can run after a clock correction, but its first attempt may already be queued.
        const origin = Math.max(delivery.origin, receipt.origin ?? delivery.origin)
        return { ...receipt, digest, at, held, sameAlert, origin }
      })
      const receipts = await Promise.all(answers)
      if (!receipts.some(Boolean)) {
        return []
      }
      // Another phone's retry can outlast an earlier receipt.
      const answeredAt = this.now()
      const ticks = performance.now()
      // A second pairing shares the token but cannot receive work queued for a removed registration.
      const registeredById = new Map<string, string>()
      // A local lease limits new sends. Its expiry doesn't cancel an already queued gateway delivery.
      for (const { deviceId, pushRegistration } of registry.listDevices()) {
        const digest = pushRegistration?.tokenDigest
        if (digest && this.matchesRecipient(deviceId, digest)) {
          registeredById.set(pushRegistration.registrationId, digest)
        }
      }
      return receipts.flatMap((receipt) => {
        if (
          !receipt ||
          registeredById.get(receipt.registrationId) !== receipt.digest ||
          versions?.get(receipt.registrationId) !== receipt.version
        ) {
          return []
        }
        const held = receipt.held && isNotificationCooldownActive(receipt.at, answeredAt)
        if (!held && (!receipt.sameAlert || answeredAt < askedAt || answeredAt < receipt.at)) {
          return []
        }
        if (!held && receipt.silent && !request.silentTokenDigests?.includes(receipt.digest)) {
          return []
        }
        // Only the digest travels back. Leave enough lifetime for the reply to reach the mirror.
        const valid = receipt.expiresAt
          ? Math.max(answeredAt, receipt.origin + ticks) + PUSH_COVERAGE_TIMEOUT_MS <
            receipt.expiresAt
          : held
        return valid ? [receipt.digest] : []
      })
    } finally {
      clearTimeout(timer)
    }
  }
}
