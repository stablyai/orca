import * as z from 'zod'
import { lazyZodSchema } from '../../../src/shared/schema/lazy-zod-schema'
import { resolveMobileDeviceLabel } from '../host-credentials/mobile-device-label'
import { encodeBase64Bytes } from '../transport/encryption/base64-byte-codec'
import { generateKeyPair } from '../transport/encryption/e2ee'
import type { PhoneSession, SignInAttempt } from './phone-account-store'
import { PHONE_PROFILE_ID, SIGN_IN_RETURN_ADDRESS } from './sign-in-page'

const REQUEST_TIMEOUT_MS = 15_000
// A new phone shows an empty page until this answers.
const OPEN_TIMEOUT_MS = 3_000
// The service locks the account before it answers.
const DELETION_TIMEOUT_MS = 60_000

/** `status` null: no answer came, so the service may or may not have acted. */
export type ServiceAnswer = { status: number | null; body?: unknown; date?: string | null }

const SessionAnswer = lazyZodSchema(() =>
  z.object({
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1),
    expiresAt: z.number(),
    cloud: z.object({ userId: z.string().min(1), email: z.string().min(1) }),
    phonePass: z.object({ token: z.string(), expiresAt: z.number() }).optional()
  })
)
const Open = lazyZodSchema(() => z.object({ clientId: z.literal('orca-mobile') }))
const Ended = lazyZodSchema(() => z.object({ error: z.literal('invalid_refresh_token') }))

function readSession(
  answer: ServiceAnswer,
  phoneKey: PhoneSession['phoneKey']
): PhoneSession | null {
  const session = answer.status === 200 ? SessionAnswer.safeParse(answer.body).data : undefined
  if (!session) {
    return null
  }
  const { accessToken, refreshToken, expiresAt, cloud, phonePass } = session
  const refreshedAt = Date.now()
  return {
    userId: cloud.userId,
    email: cloud.email,
    accessToken,
    refreshToken,
    refreshedAt,
    // Both by the service's clock when it says its time.
    accessTokenLifeMs: expiresAt - (Date.parse(answer.date ?? '') || refreshedAt),
    phoneKey,
    phonePass
  }
}

/** The sign-in service's routes for a phone. Nothing here logs: every body and address holds a secret. */
export function signInService(serviceUrl: string) {
  async function call(
    path: string,
    body?: object,
    {
      timeoutMs = REQUEST_TIMEOUT_MS,
      accessToken
    }: { timeoutMs?: number; accessToken?: string } = {}
  ): Promise<ServiceAnswer> {
    // Hermes has no AbortSignal.timeout.
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), timeoutMs)
    try {
      const response = await fetch(`${serviceUrl}/v1/desktop/${path}`, {
        credentials: 'omit',
        // Another address must never get what is sent here.
        redirect: 'error',
        headers: {
          ...(accessToken && { authorization: `Bearer ${accessToken}` }),
          ...(body && { 'content-type': 'application/json' })
        },
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
        signal: abort.signal
      })
      // Only a page in between, like a Wi-Fi login, answers in HTML; the service was not reached.
      if (response.headers.get('content-type')?.includes('text/html')) {
        return { status: null }
      }
      const date = response.headers.get('date')
      return { status: response.status, body: await response.json().catch(() => undefined), date }
    } catch {
      return { status: null }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    /** Whether the service takes phone sign-ins at all; null when it can't be asked. */
    async isOpen(): Promise<boolean | null> {
      const { status, body } = await call('auth/clients/orca-mobile', undefined, {
        timeoutMs: OPEN_TIMEOUT_MS
      })
      return status === 200 && Open.safeParse(body).success ? true : status === 404 ? false : null
    },

    async signIn(
      { state, nonce, codeVerifier }: SignInAttempt,
      code: string
    ): Promise<PhoneSession | 'unreachable' | 'failed'> {
      const { publicKey, secretKey } = generateKeyPair()
      const phoneKey = {
        publicKeyB64: encodeBase64Bytes(publicKey),
        secretKeyB64: encodeBase64Bytes(secretKey)
      }
      const answer = await call('auth/session', {
        code,
        codeVerifier,
        nonce,
        state,
        redirectUri: SIGN_IN_RETURN_ADDRESS,
        localProfileId: PHONE_PROFILE_ID,
        phoneKey: phoneKey.publicKeyB64,
        deviceName: resolveMobileDeviceLabel()
      })
      return readSession(answer, phoneKey) ?? (answer.status === null ? 'unreachable' : 'failed')
    },

    /** `ended` only on the service's own word; an outage or a proxy never signs anyone out. */
    async refresh({
      refreshToken,
      phoneKey
    }: PhoneSession): Promise<PhoneSession | 'ended' | 'unavailable'> {
      const answer = await call('auth/refresh', { refreshToken, phoneKey: phoneKey.publicKeyB64 })
      if (answer.status === 401 && Ended.safeParse(answer.body).success) {
        return 'ended'
      }
      return readSession(answer, phoneKey) ?? 'unavailable'
    },

    /**
     * True once there is nothing left to end. Works with a token that was refreshed meanwhile too: the
     * service ends the whole sign-in.
     */
    async signOut(refreshToken: string): Promise<boolean> {
      const { status, body } = await call('auth/logout', { refreshToken })
      return (status === 200 && body !== undefined) || [204, 401, 404].includes(status ?? 0)
    },

    /** Asks what stops the deletion, or starts it. */
    deletion: (accessToken: string, start?: { email: string; refreshToken: string }) =>
      call('account/deletion', start, { accessToken, timeoutMs: DELETION_TIMEOUT_MS })
  }
}

export type SignInService = ReturnType<typeof signInService>
