// Return best-effort gateway outcomes instead of throwing through notification fan-out.
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'
import { mainSessionFetch } from '../../network/main-session-fetch'
import type { E2EEKeypair } from '../rpc/server/pairing/e2ee-keypair'
import type {
  MobilePushAgentState,
  MobilePushApnsEnvironment,
  MobilePushPlatform,
  MobilePushSource
} from '../../../shared/notifications/mobile-push-contract'
import {
  PUSH_REQUEST_DEADLINE_MS,
  readPushGatewayJson,
  type PushGatewayFailure,
  type PushGatewayResult
} from './push-gateway-response'
import { PushGatewaySession } from './push-gateway-session'

const RegisterResponseSchema = lazyZodSchema(() =>
  z.object({ registrationId: z.string().min(1).max(512) })
)

const SendResponseSchema = lazyZodSchema(() =>
  z.object({
    results: z
      .array(
        z.object({
          registrationId: z.string().min(1).max(512),
          status: z.enum(['queued', 'dead', 'rate_limited', 'error'])
        })
      )
      .max(64)
  })
)

export type PushSendResult = z.infer<typeof SendResponseSchema>['results'][number]

export type PushCoverageWindow = { expiresAt: number; origin?: number }

export type PushSendNotification = {
  kind?: 'alert' | 'dismiss' | 'badge'
  /** This host's unread count; the gateway sums every host's into the phone's icon badge. */
  badge?: number
  expiresAt?: number
  sound?: boolean
  notificationId?: string
  notificationSeq: number
  notificationEpoch: string
  source: MobilePushSource
  agentState: MobilePushAgentState | null
  title: string
  body: string
  worktreeId?: string
  paneKey?: string
  executionHost?: `runtime:${string}`
}

type PushGatewayClientOptions = {
  gatewayUrl: string
  keypair: E2EEKeypair
  fetch?: typeof globalThis.fetch
  now?: () => number
}

type GatewayRequestFailure = PushGatewayFailure & { unknownOutcome?: true }
type AuthorizedResponse = { ok: true; response: Response; token: string } | GatewayRequestFailure

export class PushGatewayClient {
  private readonly origin: string
  private readonly fetchImpl: typeof globalThis.fetch
  private readonly session: PushGatewaySession
  private readonly now: () => number

  constructor(options: PushGatewayClientOptions) {
    this.origin = new URL(options.gatewayUrl).origin
    this.fetchImpl = options.fetch ?? mainSessionFetch
    this.now = options.now ?? Date.now
    this.session = new PushGatewaySession({
      origin: this.origin,
      keypair: options.keypair,
      fetchImpl: this.fetchImpl,
      now: this.now
    })
  }

  /** How far off this host's clock is, when the push service refuses sign-in for it; null otherwise. */
  async currentClockSkewMs(): Promise<number | null> {
    // Only a recorded refusal re-signs in, so a fixed clock clears it without a handshake per test.
    if (this.session.clockSkewMs() === null) {
      return null
    }
    const outcome = await this.session.ensure(null)
    return outcome.ok ? null : (outcome.clockSkewMs ?? null)
  }

  async registerDevice(input: {
    deviceId: string
    platform: MobilePushPlatform
    token: string
    apnsEnvironment?: MobilePushApnsEnvironment
  }): Promise<{ ok: true; registrationId: string } | GatewayRequestFailure> {
    const response = await this.authorized('/v1/devices', {
      method: 'POST',
      body: {
        v: 1,
        deviceId: input.deviceId,
        platform: input.platform,
        token: input.token,
        ...(input.apnsEnvironment ? { apnsEnvironment: input.apnsEnvironment } : {})
      }
    })
    if (!response.ok) {
      return response
    }
    const parsed = await readPushGatewayJson(response, RegisterResponseSchema)
    if (parsed.ok) {
      return { ok: true, registrationId: parsed.value.registrationId }
    }
    // A broken success response or upstream error can hide an accepted registration.
    return response.response.ok || response.response.status >= 500
      ? { ...parsed, unknownOutcome: true }
      : parsed
  }

  async deleteDevice(registrationId: string): Promise<boolean> {
    const response = await this.authorized(`/v1/devices/${encodeURIComponent(registrationId)}`, {
      method: 'DELETE'
    })
    if (!response.ok) {
      return false
    }
    await cancelUnreadResponseBody(response.response)
    // A gateway that no longer knows the registration is as deleted as it gets.
    return response.response.ok || response.response.status === 404
  }

  async send(input: {
    registrationIds: readonly string[]
    notification: PushSendNotification
  }): Promise<
    PushGatewayResult<{ results: readonly PushSendResult[]; coverage?: PushCoverageWindow }>
  > {
    const startedAt = this.now()
    const origin = startedAt - performance.now()
    const response = await this.authorized('/v1/send', {
      method: 'POST',
      body: {
        v: 1,
        registrationIds: [...input.registrationIds],
        notification: input.notification
      }
    })
    if (!response.ok) {
      return response
    }
    const parsed = await readPushGatewayJson(response, SendResponseSchema)
    if (!parsed.ok) {
      return parsed
    }
    // HTTP Date rounds down to seconds. Count the remaining gateway lifetime from before the request.
    const gatewayTime = Date.parse(response.response.headers.get('date') ?? '')
    const expiresAt = input.notification.expiresAt
    const coverageExpiresAt =
      expiresAt && Number.isFinite(gatewayTime)
        ? expiresAt - Math.max(0, gatewayTime + 1000 - startedAt)
        : 0
    return {
      ok: true,
      results: parsed.value.results,
      coverage: { expiresAt: coverageExpiresAt, origin }
    }
  }

  private async authorized(
    path: string,
    init: { method: string; body?: unknown }
  ): Promise<AuthorizedResponse> {
    const first = await this.sendAuthorized(path, init, null)
    if (!first.ok || first.response.status !== 401) {
      return first
    }
    // A 401 means that one session died server-side; one forced re-auth, then stop.
    await cancelUnreadResponseBody(first.response)
    const retried = await this.sendAuthorized(path, init, first.token)
    if (retried.ok && retried.response.status === 401) {
      await cancelUnreadResponseBody(retried.response)
      // A 401 after fresh authentication means temporary gateway failure; preserve send retry and report register unreachable.
      return { ok: false, reason: 'unreachable' }
    }
    return retried
  }

  private async sendAuthorized(
    path: string,
    init: { method: string; body?: unknown },
    staleToken: string | null
  ): Promise<AuthorizedResponse> {
    const outcome = await this.session.ensure(staleToken)
    if (!outcome.ok) {
      return outcome
    }
    try {
      const response = await this.fetchImpl(`${this.origin}${path}`, {
        method: init.method,
        headers: {
          authorization: `Bearer ${outcome.session.token}`,
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' })
        },
        redirect: 'error',
        signal: AbortSignal.timeout(PUSH_REQUEST_DEADLINE_MS),
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) })
      })
      return { ok: true, response, token: outcome.session.token }
    } catch {
      return { ok: false, reason: 'unreachable', unknownOutcome: true }
    }
  }
}
