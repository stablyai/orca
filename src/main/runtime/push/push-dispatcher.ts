// Send background push after socket fan-out without making sockets wait or fail on gateway results.
import {
  allowsMobilePushDelivery,
  mobilePushAlertContent
} from '../../../shared/notifications/mobile-push-alert'
import type { MobileNotificationEvent } from './notifications/runtime-mobile-notification-controller'
import { isAgentSessionQuestionAttentionKey } from '../../../shared/agent-session/view/agent-session-attention'
import {
  PushBurstSlots,
  pushBurstHolder,
  pushBurstSubject,
  type ExecutionHostPushCoverage
} from './push-burst-slots'
import {
  buildMobilePushNotificationPayload,
  redactedMobilePushNotificationId,
  type MobilePushDeliveryMode
} from './mobile-push-delivery-policy'
import { captureNotificationReplyTarget } from './notification-reply-target'
import {
  notificationHasReplyFields,
  notificationWithoutReplyFields
} from './push-notification-reply-fields'
import { dropDeadPushRegistrations, livePushTargets } from './push-target-registry'
import type { PushGatewayClient, PushSendNotification } from './push-gateway-client'
import type { DesktopPushPrompt } from './desktop-push-prompt'
import {
  capturePushPrompt,
  notificationForSound,
  notificationWithAgentPrompt
} from './push-dispatcher-prompt'
import { PushOutcomeCounters } from './push-outcome-counters'
import {
  NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS,
  type NotificationPushCoverageRequest
} from '../../../shared/rpc-contract/notifications/notifications-params'
import {
  notificationReplyFields,
  type NotificationReplyTarget
} from '../../../shared/notifications/notification-reply'
import type {
  PushDispatcherOptions,
  PushDispatcherRegistry,
  PushTarget
} from './push-dispatch-contract'

export type { PushDispatcherRegistry } from './push-dispatch-contract'
export { dropDeadPushRegistrations, livePushTargets } from './push-target-registry'

const PUSH_RETRY_DELAY_MS = 2_000
// Split requests at the gateway's per-send limit so extra paired phones still receive notifications.
export const MAX_REGISTRATIONS_PER_SEND = 20

export type PushCoverageRequest = NotificationPushCoverageRequest

const NO_COVERAGE: ReadonlySet<string> = new Set()
const NOTHING_QUEUED: ReadonlySet<string> = new Set()

export class PushDispatcher {
  private readonly slots = new PushBurstSlots()
  private readonly outcomes = new PushOutcomeCounters()
  private stopped = false
  private readonly client: Pick<PushGatewayClient, 'send'>
  private readonly registry: PushDispatcherRegistry
  private readonly deliveryMode: MobilePushDeliveryMode
  private readonly scheduleRetry: (run: () => void, delayMs: number) => void
  private readonly prompt: DesktopPushPrompt | undefined
  private readonly coverage: ExecutionHostPushCoverage | undefined
  private readonly replyFor: PushDispatcherOptions['replyFor']
  private readonly replyCategory: PushDispatcherOptions['replyCategory']
  private readonly onRegistrationsDropped: (() => void) | undefined

  constructor(options: PushDispatcherOptions) {
    this.coverage = options.coverage
    this.replyFor = options.replyFor
    this.replyCategory = options.replyCategory
    this.onRegistrationsDropped = options.onRegistrationsDropped
    this.client = options.client
    this.registry = options.registry
    this.prompt = options.prompt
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
    this.prompt?.gate.refresh()
  }

  stop(): void {
    this.stopped = true
    this.outcomes.flush()
  }

  enqueue(event: MobileNotificationEvent): void {
    if (this.stopped || this.deliveryMode === 'disabled') {
      return
    }
    // Before the coverage wait, so a newer prompt in this pane cannot replace the one that raised the alert.
    capturePushPrompt(event, this.prompt)
    const replyTarget = captureNotificationReplyTarget(event, this.replyFor)
    const executionHost = event.type === 'notification' ? event.executionHost : undefined
    const tokenDigests = executionHost
      ? livePushTargets(this.registry.listDevices(), Date.now()).flatMap(({ registration }) =>
          registration.tokenDigest && allowsMobilePushDelivery(registration.filter, event)
            ? [registration.tokenDigest]
            : []
        )
      : []
    if (!this.coverage || event.type !== 'notification' || !executionHost || !tokenDigests.length) {
      this.send(event, NO_COVERAGE, replyTarget)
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
          this.send(event, covered, replyTarget)
        }
      })
  }

  /** Of these phones, the ones a push the gateway took already holds the subject's slot for. */
  async coveredTokenDigests(request: PushCoverageRequest): Promise<string[]> {
    return !this.stopped && this.deliveryMode !== 'disabled'
      ? this.slots.coveredDigests(this.registry.listDevices(), request, Date.now())
      : []
  }

  private send(
    event: MobileNotificationEvent,
    covered: ReadonlySet<string>,
    replyTarget: NotificationReplyTarget | null
  ): void {
    try {
      const plan = this.planSend(event, covered, replyTarget)
      if (!plan) {
        return
      }
      for (const sound of [true, false]) {
        const targets = plan.targets.filter(
          (target) => (target.registration.filter.sound !== false) === sound
        )
        for (let start = 0; start < targets.length; start += MAX_REGISTRATIONS_PER_SEND) {
          const batch = targets.slice(start, start + MAX_REGISTRATIONS_PER_SEND)
          const queued = this.deliver(batch, notificationForSound(plan.notification, sound), 0)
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
    covered: ReadonlySet<string>,
    capturedReplyTarget: NotificationReplyTarget | null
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
    // Question previews cannot be recalled while gateway delivery is disabled.
    const mode = isAgentSessionQuestionAttentionKey(event.notificationId)
      ? 'redacted'
      : this.deliveryMode
    const notification = notificationWithAgentPrompt(
      buildMobilePushNotificationPayload(mode, event, content),
      event,
      mode === 'full' ? this.prompt : undefined
    )
    if (notification.category || mode !== 'full') {
      return { targets, notification }
    }
    this.replyCategory?.refresh()
    const replyTarget = this.replyCategory?.allows()
      ? captureNotificationReplyTarget(event, this.replyFor, capturedReplyTarget)
      : null
    return {
      targets,
      notification: { ...notification, ...notificationReplyFields(notification, replyTarget) }
    }
  }

  private async deliver(
    targets: readonly PushTarget[],
    notification: PushSendNotification,
    attempt: number
  ): Promise<ReadonlySet<string>> {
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
      // An older gateway rejects unknown reply fields and drops the whole alert. Send it once more
      // without those fields, and stop attaching them until the next capability probe.
      if (
        attempt === 0 &&
        result.reason === 'rejected' &&
        notificationHasReplyFields(notification)
      ) {
        this.replyCategory?.refuse()
        return await this.deliver(
          currentTargets,
          notificationWithoutReplyFields(notification),
          attempt + 1
        )
      }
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
