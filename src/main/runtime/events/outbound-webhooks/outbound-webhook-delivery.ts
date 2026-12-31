import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import type { PinnedEndpoint } from '../../../host/pinned-address-fetch'
import {
  defaultPinnedWebhookPost,
  raceWithAbort,
  type WebhookDeliveryAttemptResult,
  type WebhookPostFn
} from './outbound-webhook-http-client'
import { signWebhookPayload } from './outbound-webhook-signer'
import {
  resolveAndValidateWebhookTarget,
  WebhookDestinationError,
  type WebhookDestinationPolicy
} from './outbound-webhook-url-guard'

export { defaultPinnedWebhookPost, type WebhookDeliveryAttemptResult, type WebhookPostFn }

const MAX_QUEUE_PER_SUBSCRIPTION = 100
const MAX_ATTEMPTS = 5
const ATTEMPT_TIMEOUT_MS = 10_000
const BASE_BACKOFF_MS = 1_000
const MAX_RETRY_AFTER_MS = 60_000
const MAX_EVENT_AGE_MS = 5 * 60_000
const MAX_CONCURRENT_DELIVERIES = 16
const MAX_CONCURRENT_TESTS = 4

export type DeliveryTarget = {
  generation: number
  url: string
  secret: string
  createdByDeviceId: string | null
}

export type DeliveryDeviceAuthOutcome = 'authorized' | 'revoked' | 'indeterminate'

export type DeliveryAuthCheckResult = {
  revision: number
  statusFor: (deviceId: string) => DeliveryDeviceAuthOutcome
}

export type TestDeliveryHandle = {
  readonly signal: AbortSignal
  abortResult: () => WebhookDeliveryAttemptResult
  release: () => void
}

type QueuedItem = {
  eventId: string
  rawBody: string
  generation: number
  enqueuedAt: number
  attempts: number
}

type SubscriptionLane = {
  queue: QueuedItem[]
  running: boolean
  retryTimer: ReturnType<typeof setTimeout> | null
  activeAbort: AbortController | null
}

type ActiveTestEntry = {
  controller: AbortController
  callerDeviceId: string | null
}

export type DeliveryHooks = {
  /** Synchronous lookup of the latest committed deliverable target (or null if disabled/deleted/revoked/stale generation). */
  resolveTarget: (
    subscriptionId: string,
    expectedGeneration: number,
    options?: { allowManuallyDisabled?: boolean }
  ) => DeliveryTarget | null
  /** Synchronous current pairing revision for zero-await pre-dial staleness checks. */
  getAuthRevision: () => number
  /** Synchronous in-memory device authorization peek for zero-await pre-dial verification. */
  peekDeviceStatus: (deviceId: string) => DeliveryDeviceAuthOutcome
  /** Coalesced async device authorization check run after slow DNS right before dialing. */
  readFreshAuth: () => Promise<DeliveryAuthCheckResult>
  onAttemptComplete: (
    subscriptionId: string,
    generation: number,
    result: WebhookDeliveryAttemptResult
  ) => void
  onQueueDropped: (subscriptionId: string, generation: number) => void
}

export class OutboundWebhookDeliveryEngine {
  private readonly lanes = new Map<string, SubscriptionLane>()
  private readonly activeTestsBySubscription = new Map<string, Set<ActiveTestEntry>>()
  private readonly deliverySemaphore = new PrioritySemaphore(MAX_CONCURRENT_DELIVERIES)
  private readonly testSemaphore = new PrioritySemaphore(MAX_CONCURRENT_TESTS)
  private disposed = false

  constructor(
    private readonly policy: () => WebhookDestinationPolicy,
    private readonly hooks: DeliveryHooks,
    private readonly postFn: WebhookPostFn = defaultPinnedWebhookPost,
    private readonly now: () => number = Date.now,
    private readonly attemptTimeoutMs: number = ATTEMPT_TIMEOUT_MS
  ) {}

  enqueue(subscriptionId: string, generation: number, eventId: string, rawBody: string): void {
    if (this.disposed) {
      return
    }
    let lane = this.lanes.get(subscriptionId)
    if (!lane) {
      lane = { queue: [], running: false, retryTimer: null, activeAbort: null }
      this.lanes.set(subscriptionId, lane)
    }
    if (lane.queue.length >= MAX_QUEUE_PER_SUBSCRIPTION) {
      this.safeCall(() => this.hooks.onQueueDropped(subscriptionId, generation))
      return
    }
    lane.queue.push({ eventId, rawBody, generation, enqueuedAt: this.now(), attempts: 0 })
    if (!lane.running && !lane.retryTimer) {
      void this.pump(subscriptionId, lane)
    }
  }

  /** Cancels queued retries and aborts any in-flight delivery OR synthetic test for this subscription. */
  cancelSubscription(subscriptionId: string, reason = 'subscription_cancelled'): void {
    const lane = this.lanes.get(subscriptionId)
    if (lane) {
      lane.queue.length = 0
      if (lane.retryTimer) {
        clearTimeout(lane.retryTimer)
        lane.retryTimer = null
      }
      if (lane.activeAbort) {
        lane.activeAbort.abort(reason)
        lane.activeAbort = null
      }
      this.lanes.delete(subscriptionId)
    }
    const tests = this.activeTestsBySubscription.get(subscriptionId)
    if (tests) {
      for (const entry of tests) {
        entry.controller.abort(reason)
      }
      this.activeTestsBySubscription.delete(subscriptionId)
    }
  }

  /** Aborts in-flight synthetic tests initiated by paired callers whose authorization changed. */
  cancelTestsMatching(cancelReasonForCaller: (callerDeviceId: string) => string | null): void {
    for (const [subId, entries] of this.activeTestsBySubscription) {
      for (const entry of entries) {
        const reason = entry.callerDeviceId ? cancelReasonForCaller(entry.callerDeviceId) : null
        if (reason) {
          entry.controller.abort(reason)
          entries.delete(entry)
        }
      }
      if (entries.size === 0) {
        this.activeTestsBySubscription.delete(subId)
      }
    }
  }

  /** Cancels every active lane and test without permanently disposing the engine (used when reload detects corruption). */
  cancelAll(): void {
    for (const id of this.lanes.keys()) {
      this.cancelSubscription(id)
    }
    for (const id of this.activeTestsBySubscription.keys()) {
      this.cancelSubscription(id)
    }
  }

  /** Registers one unified cancellation handle covering the entire synthetic test lifetime (load, unseal, DNS, auth and HTTP). */
  beginTest(subscriptionId: string, callerDeviceId: string | null): TestDeliveryHandle {
    const controller = new AbortController()
    if (this.disposed) {
      controller.abort('aborted')
      return {
        signal: controller.signal,
        abortResult: () => this.abortResult(controller.signal),
        release: () => undefined
      }
    }
    const entry: ActiveTestEntry = { controller, callerDeviceId }
    let set = this.activeTestsBySubscription.get(subscriptionId)
    if (!set) {
      set = new Set()
      this.activeTestsBySubscription.set(subscriptionId, set)
    }
    set.add(entry)
    let released = false
    return {
      signal: controller.signal,
      abortResult: () => this.abortResult(controller.signal),
      release: () => {
        if (released) {
          return
        }
        released = true
        set.delete(entry)
        // Remove the map slot ONLY if it still points to this batch set so newer overlapping tests keep their cancellation handle.
        if (set.size === 0 && this.activeTestsBySubscription.get(subscriptionId) === set) {
          this.activeTestsBySubscription.delete(subscriptionId)
        }
      }
    }
  }

  /** Unified one-shot delivery for synthetic test events under one end-to-end deadline and cancellation handle. */
  async deliverTest(args: {
    handle?: TestDeliveryHandle
    subscriptionId: string
    expectedGeneration: number
    eventId: string
    rawBody: string
    callerDeviceId: string | null
    timeoutMs?: number
  }): Promise<WebhookDeliveryAttemptResult> {
    if (this.disposed) {
      return { ok: false, status: null, error: 'aborted', retryable: false }
    }
    const ownedHandle = args.handle
      ? null
      : this.beginTest(args.subscriptionId, args.callerDeviceId)
    const handle = args.handle ?? ownedHandle!
    try {
      if (handle.signal.aborted) {
        return handle.abortResult()
      }
      return await this.executeAttempt({
        subscriptionId: args.subscriptionId,
        expectedGeneration: args.expectedGeneration,
        eventId: args.eventId,
        rawBody: args.rawBody,
        allowManuallyDisabled: true,
        callerDeviceId: args.callerDeviceId,
        semaphore: this.testSemaphore,
        externalSignal: handle.signal,
        timeoutMs: args.timeoutMs
      })
    } finally {
      ownedHandle?.release()
    }
  }

  dispose(): void {
    this.disposed = true
    this.cancelAll()
  }

  /** Single network pipeline shared by queued deliveries and synthetic tests with one end-to-end deadline. */
  private async executeAttempt(args: {
    subscriptionId: string
    expectedGeneration: number
    eventId: string
    rawBody: string
    allowManuallyDisabled: boolean
    callerDeviceId: string | null
    semaphore: PrioritySemaphore
    externalSignal: AbortSignal
    timeoutMs?: number
  }): Promise<WebhookDeliveryAttemptResult> {
    const initialTarget = this.hooks.resolveTarget(args.subscriptionId, args.expectedGeneration, {
      allowManuallyDisabled: args.allowManuallyDisabled
    })
    if (!initialTarget || args.externalSignal.aborted) {
      return { ok: false, status: null, error: 'aborted', retryable: false }
    }

    const devicesToVerify = new Set<string>()
    if (initialTarget.createdByDeviceId) {
      devicesToVerify.add(initialTarget.createdByDeviceId)
    }
    if (args.callerDeviceId) {
      devicesToVerify.add(args.callerDeviceId)
    }
    for (const deviceId of devicesToVerify) {
      if (this.hooks.peekDeviceStatus(deviceId) === 'revoked') {
        return { ok: false, status: null, error: 'device_revoked', retryable: false }
      }
    }

    const attemptBudgetMs = Math.max(1, args.timeoutMs ?? this.attemptTimeoutMs)
    const attemptAbort = new AbortController()
    const startedAt = this.now()
    const onExternalAbort = (): void => attemptAbort.abort(args.externalSignal.reason ?? 'aborted')
    args.externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    const deadlineTimer = setTimeout(() => attemptAbort.abort('attempt_timeout'), attemptBudgetMs)
    if (!args.allowManuallyDisabled) {
      deadlineTimer.unref?.()
    }

    let releasePermit: (() => void) | null = null
    try {
      try {
        releasePermit = await args.semaphore.acquire(0, attemptAbort.signal)
      } catch {
        return this.abortResult(attemptAbort.signal)
      }
      if (this.disposed || attemptAbort.signal.aborted) {
        return this.abortResult(attemptAbort.signal)
      }

      // 1. Resolve & validate destination first within remaining deadline budget.
      const remainingMs = Math.max(1, attemptBudgetMs - (this.now() - startedAt))
      let resolved: { url: URL; endpoints: PinnedEndpoint[] }
      try {
        resolved = await resolveAndValidateWebhookTarget(initialTarget.url, this.policy(), {
          signal: attemptAbort.signal,
          timeoutMs: remainingMs
        })
      } catch (error) {
        if (attemptAbort.signal.aborted) {
          return this.abortResult(attemptAbort.signal)
        }
        const reason =
          error instanceof WebhookDestinationError ? error.reason : 'destination_invalid'
        return {
          ok: false,
          status: null,
          error: reason,
          retryable: reason === 'dns_failed' || reason === 'timeout'
        }
      }

      // 2. Fresh async authorization AFTER slow DNS so revocations during DNS always stop delivery.
      let checkedAuthRevision: number | null = null
      if (devicesToVerify.size > 0) {
        let authSnapshot: DeliveryAuthCheckResult
        try {
          authSnapshot = await raceWithAbort(this.hooks.readFreshAuth(), attemptAbort.signal)
        } catch {
          return this.abortResult(attemptAbort.signal)
        }
        checkedAuthRevision = authSnapshot.revision
        for (const deviceId of devicesToVerify) {
          const outcome = authSnapshot.statusFor(deviceId)
          if (outcome === 'revoked') {
            return { ok: false, status: null, error: 'device_revoked', retryable: false }
          }
          if (outcome === 'indeterminate') {
            return { ok: false, status: null, error: 'auth_unavailable', retryable: false }
          }
        }
      }

      // 3. Zero-await final synchronous gate right before dialing.
      if (this.disposed || attemptAbort.signal.aborted) {
        return this.abortResult(attemptAbort.signal)
      }
      if (checkedAuthRevision !== null) {
        if (this.hooks.getAuthRevision() !== checkedAuthRevision) {
          return { ok: false, status: null, error: 'aborted', retryable: false }
        }
        for (const deviceId of devicesToVerify) {
          const liveOutcome = this.hooks.peekDeviceStatus(deviceId)
          if (liveOutcome === 'revoked') {
            return { ok: false, status: null, error: 'device_revoked', retryable: false }
          }
          if (liveOutcome === 'indeterminate') {
            return { ok: false, status: null, error: 'auth_unavailable', retryable: false }
          }
        }
      }
      const liveTarget = this.hooks.resolveTarget(args.subscriptionId, args.expectedGeneration, {
        allowManuallyDisabled: args.allowManuallyDisabled
      })
      if (!liveTarget || liveTarget.url !== initialTarget.url) {
        return { ok: false, status: null, error: 'aborted', retryable: false }
      }

      let headers: Record<string, string>
      try {
        headers = signWebhookPayload({
          secret: liveTarget.secret,
          eventId: args.eventId,
          timestampSec: Math.floor(this.now() / 1000),
          rawBody: args.rawBody
        })
      } catch {
        return { ok: false, status: null, error: 'signing_failed', retryable: false }
      }

      try {
        const result = await this.postFn({
          url: resolved.url,
          endpoints: resolved.endpoints,
          rawBody: args.rawBody,
          headers,
          signal: attemptAbort.signal
        })
        if (attemptAbort.signal.aborted) {
          return this.abortResult(attemptAbort.signal)
        }
        return result
      } catch {
        if (attemptAbort.signal.aborted) {
          return this.abortResult(attemptAbort.signal)
        }
        return { ok: false, status: null, error: 'network_error', retryable: true }
      }
    } finally {
      clearTimeout(deadlineTimer)
      args.externalSignal.removeEventListener('abort', onExternalAbort)
      releasePermit?.()
    }
  }

  private abortResult(signal: AbortSignal): WebhookDeliveryAttemptResult {
    if (signal.reason === 'attempt_timeout') {
      return { ok: false, status: null, error: 'timeout', retryable: true }
    }
    if (signal.reason === 'device_revoked') {
      return { ok: false, status: null, error: 'device_revoked', retryable: false }
    }
    if (signal.reason === 'auth_unavailable') {
      return { ok: false, status: null, error: 'auth_unavailable', retryable: false }
    }
    return { ok: false, status: null, error: 'aborted', retryable: false }
  }

  private async pump(subscriptionId: string, lane: SubscriptionLane): Promise<void> {
    if (this.disposed || lane.running) {
      return
    }
    lane.running = true
    try {
      while (!this.disposed && lane.queue.length > 0 && this.lanes.get(subscriptionId) === lane) {
        const item = lane.queue[0]
        if (this.now() - item.enqueuedAt > MAX_EVENT_AGE_MS) {
          lane.queue.shift()
          this.safeCall(() => this.hooks.onQueueDropped(subscriptionId, item.generation))
          continue
        }
        if (!this.hooks.resolveTarget(subscriptionId, item.generation)) {
          lane.queue.shift()
          continue
        }
        item.attempts += 1
        const abort = new AbortController()
        lane.activeAbort = abort
        let result: WebhookDeliveryAttemptResult
        try {
          result = await this.executeAttempt({
            subscriptionId,
            expectedGeneration: item.generation,
            eventId: item.eventId,
            rawBody: item.rawBody,
            allowManuallyDisabled: false,
            callerDeviceId: null,
            semaphore: this.deliverySemaphore,
            externalSignal: abort.signal
          })
        } catch {
          result = { ok: false, status: null, error: 'network_error', retryable: false }
        }
        if (lane.activeAbort === abort) {
          lane.activeAbort = null
        }
        if (
          this.disposed ||
          abort.signal.aborted ||
          this.lanes.get(subscriptionId) !== lane ||
          lane.queue[0] !== item
        ) {
          return
        }
        if (!this.hooks.resolveTarget(subscriptionId, item.generation)) {
          lane.queue.shift()
          continue
        }
        if (result.error === 'device_revoked') {
          lane.queue.shift()
          continue
        }
        this.safeCall(() => this.hooks.onAttemptComplete(subscriptionId, item.generation, result))
        if (result.ok || !result.retryable || item.attempts >= MAX_ATTEMPTS) {
          lane.queue.shift()
          continue
        }
        const jitter = 0.75 + Math.random() * 0.5
        const backoff = Math.min(
          BASE_BACKOFF_MS * 4 ** (item.attempts - 1) * jitter,
          MAX_RETRY_AFTER_MS
        )
        const delayMs = result.retryAfterMs ?? Math.round(backoff)
        lane.retryTimer = setTimeout(() => {
          lane.retryTimer = null
          if (!this.disposed && this.lanes.get(subscriptionId) === lane) {
            void this.pump(subscriptionId, lane)
          }
        }, delayMs)
        lane.retryTimer.unref?.()
        return
      }
      if (lane.queue.length === 0 && !lane.retryTimer && this.lanes.get(subscriptionId) === lane) {
        this.lanes.delete(subscriptionId)
      }
    } catch (error) {
      console.warn('[outbound-webhooks] Unexpected delivery lane error:', error)
    } finally {
      lane.running = false
    }
  }

  private safeCall(fn: () => void): void {
    try {
      fn()
    } catch (error) {
      console.warn('[outbound-webhooks] Delivery hook failed:', error)
    }
  }
}
