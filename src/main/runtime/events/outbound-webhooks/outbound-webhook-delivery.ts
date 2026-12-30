import http from 'node:http'
import https from 'node:https'
import type { LookupFunction } from 'node:net'
import { isIP } from 'node:net'
import type { PinnedEndpoint } from '../../../host/pinned-address-fetch'
import { signWebhookPayload } from './outbound-webhook-signer'
import {
  resolveAndValidateWebhookTarget,
  WebhookDestinationError,
  type WebhookDestinationPolicy
} from './outbound-webhook-url-guard'

const MAX_QUEUE_PER_SUBSCRIPTION = 100
const MAX_ATTEMPTS = 5
const ATTEMPT_TIMEOUT_MS = 10_000
const BASE_BACKOFF_MS = 1_000
const MAX_RETRY_AFTER_MS = 60_000

export type WebhookDeliveryAttemptResult = {
  ok: boolean
  status: number | null
  error: string | null
  retryable: boolean
  retryAfterMs?: number
}

export type WebhookPostFn = (args: {
  url: URL
  endpoints: PinnedEndpoint[]
  rawBody: string
  headers: Record<string, string>
  signal: AbortSignal
}) => Promise<WebhookDeliveryAttemptResult>

function pinnedLookup(endpoints: PinnedEndpoint[]): LookupFunction {
  const addresses = endpoints.map(({ address }) => ({
    address,
    family: isIP(address.split('%')[0]) === 6 ? 6 : 4
  }))
  return (_hostname, options, callback) =>
    process.nextTick(() =>
      options.all
        ? callback(null, addresses)
        : callback(null, addresses[0].address, addresses[0].family)
    )
}

function parseRetryAfterMs(header: string | string[] | undefined): number | undefined {
  const raw = Array.isArray(header) ? header[0] : header
  if (!raw) {
    return undefined
  }
  const seconds = Number(raw.trim())
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
  }
  const dateMs = Date.parse(raw)
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), MAX_RETRY_AFTER_MS)
  }
  return undefined
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599)
}

export const defaultPinnedWebhookPost: WebhookPostFn = ({
  url,
  endpoints,
  rawBody,
  headers,
  signal
}) => {
  if (signal.aborted) {
    return Promise.resolve({ ok: false, status: null, error: 'aborted', retryable: false })
  }
  const client = url.protocol === 'https:' ? https : http
  const bodyBytes = Buffer.byteLength(rawBody, 'utf8')
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: WebhookDeliveryAttemptResult): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolve(result)
    }

    const request = client.request(
      url,
      {
        method: 'POST',
        agent: false,
        lookup: pinnedLookup(endpoints),
        headers: {
          ...headers,
          'Content-Length': String(bodyBytes),
          'User-Agent': 'Orca-Outbound-Webhooks/1'
        }
      },
      (response) => {
        const status = response.statusCode ?? 0
        const retryAfterMs = parseRetryAfterMs(response.headers['retry-after'])
        // Destroy immediately after reading headers so slow or stalled remote bodies never leak sockets.
        response.destroy()
        if (status >= 200 && status < 300) {
          finish({ ok: true, status, error: null, retryable: false })
          return
        }
        if (status >= 300 && status < 400) {
          finish({ ok: false, status, error: 'redirect_refused', retryable: false })
          return
        }
        finish({
          ok: false,
          status,
          error: `http_${status}`,
          retryable: isRetryableStatus(status),
          retryAfterMs
        })
      }
    )

    const onAbort = (): void => {
      request.destroy()
      finish({ ok: false, status: null, error: 'aborted', retryable: false })
    }
    signal.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      request.destroy()
      finish({ ok: false, status: null, error: 'timeout', retryable: true })
    }, ATTEMPT_TIMEOUT_MS)
    timer.unref?.()

    request.on('error', (error: NodeJS.ErrnoException) => {
      const code = error?.code
      const sanitized =
        code === 'ECONNREFUSED'
          ? 'connection_refused'
          : code === 'ETIMEDOUT'
            ? 'timeout'
            : code === 'ENOTFOUND' || code === 'EAI_AGAIN'
              ? 'dns_failed'
              : typeof code === 'string' && /TLS|CERT|SSL/i.test(code)
                ? 'tls_error'
                : 'network_error'
      finish({ ok: false, status: null, error: sanitized, retryable: sanitized !== 'tls_error' })
    })

    request.end(rawBody)
  })
}

export type DeliveryTarget = {
  id: string
  generation: number
  url: string
  secret: string
}

type QueuedItem = {
  eventId: string
  rawBody: string
  generation: number
  attempts: number
}

type SubscriptionLane = {
  queue: QueuedItem[]
  running: boolean
  retryTimer: ReturnType<typeof setTimeout> | null
  activeAbort: AbortController | null
}

export type DeliveryHooks = {
  resolveTarget: (subscriptionId: string, expectedGeneration: number) => DeliveryTarget | null
  onAttemptComplete: (
    subscriptionId: string,
    generation: number,
    result: WebhookDeliveryAttemptResult
  ) => void
  onQueueDropped: (subscriptionId: string, generation: number) => void
}

export class OutboundWebhookDeliveryEngine {
  private readonly lanes = new Map<string, SubscriptionLane>()
  private disposed = false

  constructor(
    private readonly policy: () => WebhookDestinationPolicy,
    private readonly hooks: DeliveryHooks,
    private readonly postFn: WebhookPostFn = defaultPinnedWebhookPost,
    private readonly now: () => number = Date.now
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
      this.hooks.onQueueDropped(subscriptionId, generation)
      return
    }
    lane.queue.push({ eventId, rawBody, generation, attempts: 0 })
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
      lane.activeAbort.abort()
      lane.activeAbort = null
    }
    this.lanes.delete(subscriptionId)
  }

  async deliverOnce(args: {
    url: string
    secret: string
    eventId: string
    rawBody: string
    signal?: AbortSignal
  }): Promise<WebhookDeliveryAttemptResult> {
    if (args.signal?.aborted) {
      return { ok: false, status: null, error: 'aborted', retryable: false }
    }
    let resolved: { url: URL; endpoints: PinnedEndpoint[] }
    try {
      resolved = await resolveAndValidateWebhookTarget(args.url, this.policy())
    } catch (error) {
      const reason = error instanceof WebhookDestinationError ? error.reason : 'destination_invalid'
      return {
        ok: false,
        status: null,
        error: reason,
        retryable: reason === 'dns_failed'
      }
    }
    // Recheck cancellation after async DNS resolution so cancelled/deleted subscriptions never POST.
    if (args.signal?.aborted) {
      return { ok: false, status: null, error: 'aborted', retryable: false }
    }
    const headers = signWebhookPayload({
      secret: args.secret,
      eventId: args.eventId,
      timestampSec: Math.floor(this.now() / 1000),
      rawBody: args.rawBody
    })
    const controller = new AbortController()
    const onExternalAbort = (): void => controller.abort()
    args.signal?.addEventListener('abort', onExternalAbort, { once: true })
    try {
      return await this.postFn({
        url: resolved.url,
        endpoints: resolved.endpoints,
        rawBody: args.rawBody,
        headers,
        signal: controller.signal
      })
    } finally {
      args.signal?.removeEventListener('abort', onExternalAbort)
    }
  }

  dispose(): void {
    this.disposed = true
    for (const id of this.lanes.keys()) {
      this.cancelSubscription(id)
    }
  }

  private async pump(subscriptionId: string, lane: SubscriptionLane): Promise<void> {
    if (this.disposed || lane.running) {
      return
    }
    lane.running = true
    try {
      while (!this.disposed && lane.queue.length > 0) {
        const item = lane.queue[0]
        const target = this.hooks.resolveTarget(subscriptionId, item.generation)
        if (!target) {
          lane.queue.shift()
          continue
        }
        item.attempts += 1
        const abort = new AbortController()
        lane.activeAbort = abort
        const result = await this.deliverOnce({
          url: target.url,
          secret: target.secret,
          eventId: item.eventId,
          rawBody: item.rawBody,
          signal: abort.signal
        })
        if (lane.activeAbort === abort) {
          lane.activeAbort = null
        }
        if (this.disposed || abort.signal.aborted) {
          return
        }
        this.hooks.onAttemptComplete(subscriptionId, item.generation, result)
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
          void this.pump(subscriptionId, lane)
        }, delayMs)
        lane.retryTimer.unref?.()
        return
      }
    } finally {
      lane.running = false
    }
  }
}
