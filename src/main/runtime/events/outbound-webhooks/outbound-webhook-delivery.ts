import type { PinnedEndpoint } from '../../../host/pinned-address-fetch'
import {
  defaultPinnedWebhookPost,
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

class ConcurrencyGate {
  private active = 0
  private readonly waiters: { grant: () => void; cancel: () => void }[] = []

  constructor(private readonly max: number) {}

  async acquire(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) {
      return false
    }
    if (this.active < this.max) {
      this.active += 1
      return true
    }
    return await new Promise<boolean>((resolve) => {
      let settled = false
      const waiter = {
        grant: () => {
          if (settled) {
            return
          }
          settled = true
          signal.removeEventListener('abort', onAbort)
          this.active += 1
          resolve(true)
        },
        cancel: () => {
          if (settled) {
            return
          }
          settled = true
          signal.removeEventListener('abort', onAbort)
          resolve(false)
        }
      }
      const onAbort = (): void => {
        const idx = this.waiters.indexOf(waiter)
        if (idx !== -1) {
          this.waiters.splice(idx, 1)
        }
        waiter.cancel()
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.waiters.push(waiter)
    })
  }

  release(): void {
    this.active = Math.max(0, this.active - 1)
    this.waiters.shift()?.grant()
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new Error('aborted'))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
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

export type DeliveryHooks = {
  /** Synchronous lookup of the latest committed deliverable target (or null if disabled/deleted/revoked/stale generation). */
  resolveTarget: (
    subscriptionId: string,
    expectedGeneration: number,
    options?: { allowManuallyDisabled?: boolean }
  ) => DeliveryTarget | null
  /** Coalesced async device authorization check (only called when createdByDeviceId is non-null). */
  authorizeDevice: (deviceId: string) => Promise<DeliveryDeviceAuthOutcome>
  onAttemptComplete: (
    subscriptionId: string,
    generation: number,
    result: WebhookDeliveryAttemptResult
  ) => void
  onQueueDropped: (subscriptionId: string, generation: number) => void
}

export class OutboundWebhookDeliveryEngine {
  private readonly lanes = new Map<string, SubscriptionLane>()
  private readonly activeTests = new Set<AbortController>()
  private readonly deliveryGate = new ConcurrencyGate(MAX_CONCURRENT_DELIVERIES)
  private readonly testGate = new ConcurrencyGate(MAX_CONCURRENT_TESTS)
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

  /** Cancels queued retries and aborts any in-flight delivery for a disabled, updated, revoked or deleted subscription. */
  cancelSubscription(subscriptionId: string): void {
    const lane = this.lanes.get(subscriptionId)
    if (!lane) {
      return
    }
    lane.queue.length = 0
    if (lane.retryTimer) {
      clearTimeout(lane.retryTimer)
      lane.retryTimer = null
    }
    if (lane.activeAbort) {
      lane.activeAbort.abort('subscription_cancelled')
      lane.activeAbort = null
    }
    this.lanes.delete(subscriptionId)
  }

  /** Unified one-shot delivery for synthetic test events; honors revocation, generation, DNS/IP guard and disposal. */
  async deliverTest(args: {
    subscriptionId: string
    expectedGeneration: number
    eventId: string
    rawBody: string
  }): Promise<WebhookDeliveryAttemptResult> {
    if (this.disposed) {
      return { ok: false, status: null, error: 'aborted', retryable: false }
    }
    const controller = new AbortController()
    this.activeTests.add(controller)
    try {
      return await this.executeAttempt({
        subscriptionId: args.subscriptionId,
        expectedGeneration: args.expectedGeneration,
        eventId: args.eventId,
        rawBody: args.rawBody,
        allowManuallyDisabled: true,
        gate: this.testGate,
        externalSignal: controller.signal
      })
    } finally {
      this.activeTests.delete(controller)
    }
  }

  dispose(): void {
    this.disposed = true
    for (const id of this.lanes.keys()) {
      this.cancelSubscription(id)
    }
    for (const controller of this.activeTests) {
      controller.abort('disposed')
    }
    this.activeTests.clear()
  }

  /** Single network pipeline shared by queued deliveries and synthetic tests with one end-to-end deadline. */
  private async executeAttempt(args: {
    subscriptionId: string
    expectedGeneration: number
    eventId: string
    rawBody: string
    allowManuallyDisabled: boolean
    gate: ConcurrencyGate
    externalSignal: AbortSignal
  }): Promise<WebhookDeliveryAttemptResult> {
    const initialTarget = this.hooks.resolveTarget(args.subscriptionId, args.expectedGeneration, {
      allowManuallyDisabled: args.allowManuallyDisabled
    })
    if (!initialTarget || args.externalSignal.aborted) {
      return { ok: false, status: null, error: 'aborted', retryable: false }
    }

    const attemptAbort = new AbortController()
    const startedAt = this.now()
    const onExternalAbort = (): void => attemptAbort.abort(args.externalSignal.reason ?? 'aborted')
    args.externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    const deadlineTimer = setTimeout(
      () => attemptAbort.abort('attempt_timeout'),
      this.attemptTimeoutMs
    )
    deadlineTimer.unref?.()

    let acquired = false
    try {
      acquired = await args.gate.acquire(attemptAbort.signal)
      if (!acquired || this.disposed || attemptAbort.signal.aborted) {
        return this.abortResult(attemptAbort.signal)
      }

      if (initialTarget.createdByDeviceId) {
        let authOutcome: DeliveryDeviceAuthOutcome
        try {
          authOutcome = await raceWithAbort(
            this.hooks.authorizeDevice(initialTarget.createdByDeviceId),
            attemptAbort.signal
          )
        } catch {
          return this.abortResult(attemptAbort.signal)
        }
        if (authOutcome === 'revoked') {
          return { ok: false, status: null, error: 'device_revoked', retryable: false }
        }
        if (authOutcome === 'indeterminate') {
          return { ok: false, status: null, error: 'auth_unavailable', retryable: false }
        }
      }

      const remainingMs = Math.max(1, this.attemptTimeoutMs - (this.now() - startedAt))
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

      // Final synchronous committed-target & generation check right before dialing (zero await gap).
      if (this.disposed || attemptAbort.signal.aborted) {
        return this.abortResult(attemptAbort.signal)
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
        return await this.postFn({
          url: resolved.url,
          endpoints: resolved.endpoints,
          rawBody: args.rawBody,
          headers,
          signal: attemptAbort.signal
        })
      } catch {
        if (attemptAbort.signal.aborted) {
          return this.abortResult(attemptAbort.signal)
        }
        return { ok: false, status: null, error: 'network_error', retryable: true }
      }
    } finally {
      clearTimeout(deadlineTimer)
      args.externalSignal.removeEventListener('abort', onExternalAbort)
      if (acquired) {
        args.gate.release()
      }
    }
  }

  private abortResult(signal: AbortSignal): WebhookDeliveryAttemptResult {
    const timedOut = signal.reason === 'attempt_timeout'
    return {
      ok: false,
      status: null,
      error: timedOut ? 'timeout' : 'aborted',
      retryable: timedOut
    }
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
            gate: this.deliveryGate,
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
