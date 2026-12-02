// Client for Sandbox Control's personal delegation API (C1d, `/v1/bot-workers/attempts`), as the
// signed-in user with the same short-lived sandbox token as the workspace client.
import type { z } from 'zod'
import {
  DelegationAttemptResponse,
  ListDelegationAttemptsResponse,
  type ConsumeDelegationAttemptRequest,
  type CancelDelegationAttemptRequest,
  type DelegationAttempt,
  type PutDelegationAttemptRequest
} from '../../../shared/cloud-bots/bot-delegation-wire'
import { CloudBotsErrorBody } from '../../../shared/cloud-bots/cloud-bots-errors'

const TIMEOUT_MS = 20_000
const MAX_RESPONSE_BYTES = 1024 * 1024

/**
 * `status` 0 is no answer at all (offline, timeout): the outcome is unknown, so the same request is
 * sent again. Any answer with a code is the server's decision.
 */
export class CloudDelegationError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfterMs?: number
  ) {
    super(message)
    this.name = 'CloudDelegationError'
  }

  /** The server decided, and a resend of the same request gets the same answer. */
  get definitive(): boolean {
    return (
      this.status >= 400 &&
      this.status < 500 &&
      this.status !== 408 &&
      this.status !== 429 &&
      this.code !== 'unauthenticated'
    )
  }
}

export type CloudDelegationClient = {
  put(attemptId: string, body: PutDelegationAttemptRequest): Promise<DelegationAttempt>
  get(attemptId: string): Promise<DelegationAttempt>
  listUnconsumed(
    consumer: string
  ): Promise<{ attempts: DelegationAttempt[]; ownedElsewhere: number }>
  consume(
    attemptId: string,
    body: z.input<typeof ConsumeDelegationAttemptRequest>
  ): Promise<DelegationAttempt>
  cancel(
    attemptId: string,
    body: z.input<typeof CancelDelegationAttemptRequest>
  ): Promise<DelegationAttempt>
}

export function createCloudDelegationClient(options: {
  baseUrl: string
  getAccessToken: (signal?: AbortSignal) => Promise<string>
  fetch?: typeof fetch
}): CloudDelegationClient {
  const doFetch = options.fetch ?? fetch
  const base = new URL(options.baseUrl)

  async function call<T>(
    method: 'GET' | 'PUT' | 'POST',
    path: string,
    schema: z.ZodType<T>,
    body?: unknown
  ): Promise<T> {
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    let response: Response
    try {
      const token = await options.getAccessToken(signal)
      response = await doFetch(new URL(path, base), {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        // A redirect could forward the bearer token to another origin.
        redirect: 'manual',
        signal
      })
    } catch (error) {
      throw new CloudDelegationError(
        0,
        signal.aborted ? 'timeout' : 'unavailable',
        errorText(error)
      )
    }
    const text = await response.text().catch(() => '')
    if (text.length > MAX_RESPONSE_BYTES) {
      throw new CloudDelegationError(response.status, 'invalid_response', 'Response too large.')
    }
    let payload: unknown = null
    try {
      payload = text ? JSON.parse(text) : null
    } catch {
      payload = null
    }
    if (!response.ok) {
      const envelope = CloudBotsErrorBody.safeParse(payload)
      throw envelope.success
        ? new CloudDelegationError(
            response.status,
            envelope.data.error.code,
            envelope.data.error.message,
            envelope.data.error.retryAfterMs
          )
        : new CloudDelegationError(response.status, 'error', `HTTP ${response.status}`)
    }
    const parsed = schema.safeParse(payload)
    if (!parsed.success) {
      // Answered but unreadable: treated as unknown, so the same request goes out again.
      throw new CloudDelegationError(0, 'invalid_response', 'Unreadable response from Orca Cloud.')
    }
    return parsed.data
  }

  const attemptPath = (attemptId: string) =>
    `/v1/bot-workers/attempts/${encodeURIComponent(attemptId)}`
  return {
    put: async (attemptId, body) =>
      (await call('PUT', attemptPath(attemptId), DelegationAttemptResponse, body)).attempt,
    get: async (attemptId) =>
      (await call('GET', attemptPath(attemptId), DelegationAttemptResponse)).attempt,
    listUnconsumed: async (consumer) => {
      const query = new URLSearchParams({ unconsumed: '1', consumer })
      const answer = await call(
        'GET',
        `/v1/bot-workers/attempts?${query.toString()}`,
        ListDelegationAttemptsResponse
      )
      return { attempts: answer.attempts, ownedElsewhere: answer.ownedElsewhere ?? 0 }
    },
    consume: async (attemptId, body) =>
      (await call('POST', `${attemptPath(attemptId)}/consume`, DelegationAttemptResponse, body))
        .attempt,
    cancel: async (attemptId, body) =>
      (await call('POST', `${attemptPath(attemptId)}/cancel`, DelegationAttemptResponse, body))
        .attempt
  }
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200)
}
