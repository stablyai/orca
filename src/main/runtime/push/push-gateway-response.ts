// Classify handshake and authorized responses identically so retries and refusal reasons cannot diverge.
import type { z } from 'zod'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'

export const PUSH_REQUEST_DEADLINE_MS = 15_000

export type PushGatewayFailure = {
  ok: false
  reason: 'unreachable' | 'rejected'
  /** Set when sign-in was refused because this host's clock is this far ahead (negative: behind). */
  clockSkewMs?: number
}
export type PushGatewayResult<T> = ({ ok: true } & T) | PushGatewayFailure
export type PushGatewayResponse = { ok: true; response: Response } | PushGatewayFailure

/** Unauthenticated POST; the handshake legs run before any session exists. */
export async function postPushGatewayJson(
  fetchImpl: typeof globalThis.fetch,
  url: string,
  body: unknown
): Promise<PushGatewayResponse> {
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // A 307 would replay the proof, and later the phone's token, to whatever
      // origin the redirect named.
      redirect: 'error',
      signal: AbortSignal.timeout(PUSH_REQUEST_DEADLINE_MS),
      body: JSON.stringify(body)
    })
    return { ok: true, response }
  } catch (error) {
    const cause: unknown = error instanceof Error ? error.cause : undefined
    const failures: unknown[] = cause instanceof AggregateError ? cause.errors : [cause]
    const codes = ['ETIMEDOUT', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].filter((code) =>
      failures.some(
        (failure) => failure instanceof Error && 'code' in failure && failure.code === code
      )
    )
    if (codes.length > 0) {
      console.warn(`[push] Push gateway handshake connection failed (${codes.join(', ')})`)
    }
    return { ok: false, reason: 'unreachable' }
  }
}

export async function readPushGatewayJson<TSchema extends z.ZodType>(
  result: PushGatewayResponse,
  schema: TSchema
): Promise<{ ok: true; value: z.infer<TSchema> } | PushGatewayFailure> {
  if (!result.ok) {
    return result
  }
  const { response } = result
  if (!response.ok) {
    await cancelUnreadResponseBody(response)
    // A proxy authentication failure (407) says nothing about gateway acceptance.
    const retryable = response.status === 407 || response.status === 429 || response.status >= 500
    return { ok: false, reason: retryable ? 'unreachable' : 'rejected' }
  }
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    await cancelUnreadResponseBody(response)
    return { ok: false, reason: 'unreachable' }
  }
  const parsed = schema.safeParse(payload)
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, reason: 'rejected' }
}
