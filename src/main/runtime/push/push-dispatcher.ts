// Send background push after socket fan-out without making sockets wait or fail on gateway results.
import {
  allowsMobilePushDelivery,
  mobilePushAlertContent
} from '../../../shared/notifications/mobile-push-alert'
import type { MobileNotificationEvent } from './notifications/runtime-mobile-notification-controller'
import {
  PushBurstSlots,
  pushBurstHolder,
  pushBurstSubject,
  type ExecutionHostPushCoverage
} from './push-burst-slots'
import type { PushGatewayClient, PushSendNotification } from './push-gateway-client'
import { PushOutcomeCounters } from './push-outcome-counters'
import {
  NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS,
  type NotificationPushCoverageRequest
} from '../../../shared/rpc-contract/notifications/notifications-params'
import {
  buildMobilePushNotificationPayload,
  SentMobilePushAlertModes,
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
  /** Read per send, so a mode change in Settings applies to the next push. */
  readDeliveryMode?: () => MobilePushDeliveryMode
  /** Test seam: lets a suite drive the single retry without real time. */
  scheduleRetry?: (run: () => void, delayMs: number) => void
  coverage?: ExecutionHostPushCoverage
  onRegistrationsDropped?: () => void
}

export type PushCoverageRequest = NotificationPushCoverageRequest

const NO_COVERAGE: ReadonlySet<string> = new Set()
const NOTHING_QUEUED: ReadonlySet<string> = new Set()

export class PushDispatcher {
  private readonly slots = new PushBurstSlots()
  private readonly outcomes = new PushOutcomeCounters()
  private stopped = false
  private readonly client: Pick<PushGatewayClient, 'send'>
  private readonly registry: PushDispatcherRegistry
  private readonly readDeliveryMode: () => MobilePushDeliveryMode
  private readonly sentAlertModes = new SentMobilePushAlertModes()
  private readonly scheduleRetry: (run: () => void, delayMs: number) => void
  private readonly coverage: ExecutionHostPushCoverage | undefined
  private readonly onRegistrationsDropped: (() => void) | undefined

  constructor(options: PushDispatcherOptions) {
    this.coverage = options.coverage
    this.onRegistrationsDropped = options.onRegistrationsDropped
    this.client = options.client
    this.registry = options.registry
    this.readDeliveryMode = options.readDeliveryMode ?? (() => 'full')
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
    if (this.stopped || this.readDeliveryMode() === 'disabled') {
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
        subject: pushBurstSubject(event)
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

  /** Of these phones, the ones a push the gateway took already holds the subject's slot for. */
  async coveredTokenDigests(request: PushCoverageRequest): Promise<string[]> {
    return !this.stopped && this.readDeliveryMode() !== 'disabled'
      ? this.slots.coveredDigests(this.registry.listDevices(), request, Date.now())
      : []
  }

  private send(event: MobileNotificationEvent, covered: ReadonlySet<string>): void {
    try {
      const plan = this.planSend(event, covered)
      if (!plan) {
        return
      }
      for (const sound of [true, false]) {
        const targets = plan.targets.filter(
          (target) => (target.registration.filter.sound !== false) === sound
        )
        for (let start = 0; start < targets.length; start += MAX_REGISTRATIONS_PER_SEND) {
          const batch = targets.slice(start, start + MAX_REGISTRATIONS_PER_SEND)
          const queued = this.deliver(
            batch,
            (mode) => ({ ...plan.build(mode), ...(!sound ? { sound: false } : {}) }),
            0
          )
          for (const { slot, registration } of batch) {
            if (slot) {
              this.slots.recordDelivery(
                slot,
                queued.then((ids) =>
                  ids.has(registration.registrationId) ? registration.tokenDigest : undefined
                )
              )
            }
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
  ): {
    targets: PushTarget[]
    /** Built at send time, so a retry follows the mode the user has since chosen. */
    build: (mode: MobilePushDeliveryMode) => PushSendNotification
  } | null {
    // The coverage ask is async, so the mode may have turned off since enqueue.
    if (this.readDeliveryMode() === 'disabled') {
      return null
    }
    // Fixed per event, so a same-mode retry replays the identical payload the gateway may already hold.
    const expiresAt = Date.now() + 300_000
    if (event.type === 'dismiss') {
      const target = event.dismissedDelivery ?? event
      if (target.notificationSeq === undefined || !target.notificationEpoch) {
        return null
      }
      const { notificationId, notificationSeq, notificationEpoch } = target
      return {
        targets: livePushTargets(this.registry.listDevices(), Date.now()),
        build: (mode) => ({
          kind: 'dismiss',
          expiresAt,
          notificationId: this.sentAlertModes.dismissNotificationId(notificationId, mode),
          notificationSeq,
          notificationEpoch,
          source: 'agent-task-complete',
          agentState: null,
          title: 'Orca',
          body: '',
          sound: false
        })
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
        (registration.tokenDigest !== undefined && covered.has(registration.tokenDigest))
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
      build: (mode) => {
        if (event.notificationId) {
          this.sentAlertModes.record(event.notificationId, mode)
        }
        return { ...buildMobilePushNotificationPayload(mode, event, content), expiresAt }
      }
    }
  }

  private async deliver(
    targets: readonly PushTarget[],
    build: (mode: MobilePushDeliveryMode) => PushSendNotification,
    attempt: number
  ): Promise<ReadonlySet<string>> {
    const mode = this.readDeliveryMode()
    if (this.stopped || mode === 'disabled') {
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
        // A retry is rebuilt, so it never carries content the user has since chosen to hide.
        notification: build(mode),
        stillAllowed: () => !this.stopped && this.readDeliveryMode() === mode
      })
      if (this.stopped) {
        return NOTHING_QUEUED
      }
      if (result.ok) {
        for (const entry of result.results) {
          if (entry.status === 'error' || entry.status === 'rate_limited') {
            this.outcomes.record(entry.status)
          }
        }
        if (dropDeadPushRegistrations(this.registry, targets, result.results)) {
          this.onRegistrationsDropped?.()
        }
        return new Set(
          result.results.flatMap((entry) =>
            entry.status === 'queued' ? [entry.registrationId] : []
          )
        )
      }
      this.outcomes.record(result.reason)
      // Retry transport misses once; an identical refused payload will be refused again.
      if (attempt === 0 && result.reason === 'unreachable') {
        // Inside this delivery, so a mirroring host's coverage ask waits for the retry's outcome.
        return await new Promise((resolve) => {
          this.scheduleRetry(
            () => resolve(this.deliver(targets, build, attempt + 1)),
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
