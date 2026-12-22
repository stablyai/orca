// Send background push after socket fan-out without making sockets wait or fail on gateway results.
import {
  allowsMobilePushDelivery,
  mobilePushAlertContent
} from '../../../shared/notifications/mobile-push-alert'
import type { MobileNotificationEvent } from './notifications/runtime-mobile-notification-controller'
import { isAgentSessionQuestionAttentionKey } from '../../../shared/agent-session/view/agent-session-attention'
import {
  PushBurstSlots,
  pushAlertId,
  pushBurstHolder,
  pushBurstSubject,
  type ExecutionHostPushCoverage
} from './push-burst-slots'
import type {
  PushCoverageWindow,
  PushGatewayClient,
  PushSendNotification
} from './push-gateway-client'
import { PushOutcomeCounters } from './push-outcome-counters'
import {
  NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS,
  type NotificationPushCoverageRequest
} from '../../../shared/rpc-contract/notifications/notifications-params'
import {
  buildMobilePushNotificationPayload,
  redactedMobilePushNotificationId,
  type MobilePushDeliveryMode
} from './mobile-push-delivery-policy'

import {
  dropDeadPushRegistrations,
  livePushTargets,
  type PushDispatcherRegistry,
  type PushTarget
} from './push-target-registry'

export {
  dropDeadPushRegistrations,
  livePushTargets,
  type PushDispatcherRegistry
} from './push-target-registry'

const PUSH_RETRY_DELAY_MS = 2_000
// Split requests at the gateway's per-send limit so extra paired phones still receive notifications.
export const MAX_REGISTRATIONS_PER_SEND = 20

type PushDispatcherOptions = {
  client: Pick<PushGatewayClient, 'send'>
  registry: PushDispatcherRegistry
  deliveryMode?: MobilePushDeliveryMode
  /** Test seam: lets a suite drive the single retry without real time. */
  scheduleRetry?: (run: () => void, delayMs: number) => void
  coverage?: ExecutionHostPushCoverage
  onRegistrationsDropped?: () => void
}

export type PushCoverageRequest = NotificationPushCoverageRequest

const NO_COVERAGE: ReadonlySet<string> = new Set()
const NOTHING_QUEUED: ReadonlyMap<string, PushCoverageWindow> = new Map()

export class PushDispatcher {
  private readonly slots = new PushBurstSlots()
  // A first renewal keeps the initial version (undefined). A switch suspends it (null) until confirmed.
  private readonly recipientVersions = new Map<string, symbol | null | undefined>()
  private readonly outcomes = new PushOutcomeCounters()
  private stopped = false
  private readonly client: Pick<PushGatewayClient, 'send'>
  private readonly registry: PushDispatcherRegistry
  private readonly deliveryMode: MobilePushDeliveryMode
  private readonly scheduleRetry: (run: () => void, delayMs: number) => void
  private readonly coverage: ExecutionHostPushCoverage | undefined
  private readonly onRegistrationsDropped: (() => void) | undefined

  constructor(options: PushDispatcherOptions) {
    this.coverage = options.coverage
    this.onRegistrationsDropped = options.onRegistrationsDropped
    this.client = options.client
    this.registry = options.registry
    this.deliveryMode = options.deliveryMode ?? 'full'
    this.scheduleRetry =
      options.scheduleRetry ??
      ((run, delayMs) => {
        // Why: a pending push retry must never hold the app open at quit.
        setTimeout(run, delayMs).unref?.()
      })
  }

  start(): void {
    this.stopped = false
  }

  stop(): void {
    this.stopped = true
    this.outcomes.flush()
  }

  enqueue(event: MobileNotificationEvent): void {
    if (this.stopped || this.deliveryMode === 'disabled') {
      return
    }
    const executionHost = event.type === 'notification' ? event.executionHost : undefined
    const tokenDigests = executionHost
      ? livePushTargets(this.registry.listDevices(), Date.now()).flatMap(({ registration }) =>
          registration.tokenDigest && allowsMobilePushDelivery(registration.filter, event)
            ? [registration.tokenDigest]
            : []
        )
      : []
    if (!this.coverage || event.type !== 'notification' || !executionHost || !tokenDigests.length) {
      this.send(event, NO_COVERAGE)
      return
    }
    // A mirrored session's own host may already have pushed the phones it has; this copy is for the rest.
    void this.coverage
      .ask(executionHost, {
        // Phones past the cap are not asked about, so they keep this desktop's copy.
        tokenDigests: tokenDigests.slice(0, NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS),
        subject: pushBurstSubject(event),
        alertId: pushAlertId(event)
      })
      .catch((error: unknown) => {
        console.warn('[push] Could not ask the execution host which phones it pushes:', error)
        return NO_COVERAGE
      })
      .then((covered) => {
        if (!this.stopped) {
          this.send(event, covered)
        }
      })
  }

  // An accepted token switch invalidates older receipts, even if the local save fails.
  suspendCoverage(registrationId: string): void {
    this.setRecipientVersion(registrationId, null)
  }

  beginRegistration(deviceId: string, tokenDigest: string): () => void {
    return this.slots.beginRegistration(this.registry, deviceId, tokenDigest)
  }

  confirmCoverage(registrationId: string): void {
    if (this.recipientVersions.get(registrationId) === null) {
      this.setRecipientVersion(registrationId, Symbol())
    } else if (!this.recipientVersions.has(registrationId)) {
      this.setRecipientVersion(registrationId, undefined)
    }
  }

  private setRecipientVersion(registrationId: string, version: symbol | null | undefined): void {
    const current = new Set(
      this.registry.listDevices().map((row) => row.pushRegistration?.registrationId)
    )
    for (const id of this.recipientVersions.keys()) {
      if (!current.has(id)) {
        this.recipientVersions.delete(id)
      }
    }
    this.recipientVersions.set(registrationId, version)
  }

  /** Of these phones, the ones a push the gateway took already holds the subject's slot for. */
  async coveredTokenDigests(request: PushCoverageRequest): Promise<string[]> {
    return !this.stopped && this.deliveryMode !== 'disabled'
      ? this.slots.coveredDigests(this.registry, request, this.recipientVersions)
      : []
  }

  private send(event: MobileNotificationEvent, covered: ReadonlySet<string>): void {
    try {
      const plan = this.planSend(event, covered)
      if (!plan) {
        return
      }
      const alertId =
        event.type === 'notification' && !event.executionHost ? pushAlertId(event) : undefined
      for (const sound of [true, false]) {
        const targets = plan.targets.filter(
          (target) => (target.registration.filter.sound !== false) === sound
        )
        for (let start = 0; start < targets.length; start += MAX_REGISTRATIONS_PER_SEND) {
          const batch = targets.slice(start, start + MAX_REGISTRATIONS_PER_SEND)
          const queued = this.deliver(
            batch,
            { ...plan.notification, ...(!sound ? { sound: false } : {}) },
            0
          )
          for (const { slot, registration } of batch) {
            const { registrationId, tokenDigest } = registration
            const version = this.recipientVersions.get(registrationId)
            if (!slot || version === null) {
              continue
            }
            const receipt = queued.then((receipts) => {
              const coverage = receipts.get(registrationId)
              return coverage && { ...coverage, digest: tokenDigest, registrationId, version }
            })
            // A restart can leave the previous token on disk after the gateway changed it.
            const confirmed = this.recipientVersions.has(registrationId)
            this.slots.recordDelivery(slot, receipt, confirmed ? alertId : undefined)
          }
        }
      }
    } catch (error) {
      console.warn('[push] Failed to prepare a push notification:', error)
    }
  }

  private planSend(
    event: MobileNotificationEvent,
    covered: ReadonlySet<string>
  ): { targets: PushTarget[]; notification: PushSendNotification } | null {
    if (event.type === 'dismiss') {
      const target = event.dismissedDelivery ?? event
      if (target.notificationSeq === undefined || !target.notificationEpoch) {
        return null
      }
      return {
        targets: livePushTargets(this.registry.listDevices(), Date.now()),
        notification: {
          kind: 'dismiss',
          expiresAt: Date.now() + 300_000,
          notificationId:
            this.deliveryMode === 'redacted' ||
            isAgentSessionQuestionAttentionKey(target.notificationId)
              ? redactedMobilePushNotificationId(target.notificationId)
              : target.notificationId,
          notificationSeq: target.notificationSeq,
          notificationEpoch: target.notificationEpoch,
          source: 'agent-task-complete',
          agentState: null,
          title: 'Orca',
          body: '',
          sound: false
        }
      }
    }
    const content = mobilePushAlertContent(event)
    if (!content) {
      return null
    }
    const targets = livePushTargets(this.registry.listDevices(), Date.now()).flatMap((target) => {
      const { deviceId, registration } = target
      if (
        !allowsMobilePushDelivery(registration.filter, event) ||
        this.slots.isCovered(target, covered, this.recipientVersions)
      ) {
        return []
      }
      if (event.emittedAt === undefined) {
        return [target]
      }
      const holder = pushBurstHolder(deviceId, registration.tokenDigest)
      const slot = this.slots.reserve(holder, pushBurstSubject(event), event.emittedAt)
      return slot ? [{ ...target, slot }] : []
    })
    if (targets.length === 0) {
      return null
    }
    return {
      targets,
      // Question previews cannot be recalled while gateway delivery is disabled.
      notification: buildMobilePushNotificationPayload(
        isAgentSessionQuestionAttentionKey(event.notificationId) ? 'redacted' : this.deliveryMode,
        event,
        content
      )
    }
  }

  private async deliver(
    targets: readonly PushTarget[],
    notification: PushSendNotification,
    attempt: number
  ): Promise<ReadonlyMap<string, PushCoverageWindow>> {
    if (this.stopped) {
      return NOTHING_QUEUED
    }
    const currentTargets = targets.filter((target) =>
      this.registry
        .listDevices()
        .some(
          (device) =>
            device.deviceId === target.deviceId &&
            device.pushRegistration === target.registration &&
            target.registration.expiresAt > Date.now()
        )
    )
    if (!currentTargets.length) {
      return NOTHING_QUEUED
    }
    try {
      const result = await this.client.send({
        registrationIds: currentTargets.map((target) => target.registration.registrationId),
        notification
      })
      if (this.stopped) {
        return NOTHING_QUEUED
      }
      if (result.ok) {
        const queued = new Map<string, PushCoverageWindow>()
        for (const entry of result.results) {
          if (entry.status === 'queued') {
            queued.set(entry.registrationId, result.coverage ?? { expiresAt: 0 })
          }
          if (entry.status === 'error' || entry.status === 'rate_limited') {
            this.outcomes.record(entry.status)
          }
        }
        if (dropDeadPushRegistrations(this.registry, targets, result.results)) {
          this.onRegistrationsDropped?.()
        }
        return queued
      }
      this.outcomes.record(result.reason)
      // Retry transport misses once; an identical refused payload will be refused again.
      if (attempt === 0 && result.reason === 'unreachable') {
        // Inside this delivery, so a mirroring host's coverage ask waits for the retry's outcome.
        return await new Promise((resolve) => {
          this.scheduleRetry(
            () => resolve(this.deliver(targets, notification, attempt + 1)),
            PUSH_RETRY_DELAY_MS
          )
        })
      }
    } catch (error) {
      console.warn('[push] Push send failed:', error)
    }
    return NOTHING_QUEUED
  }
}
