import * as z from 'zod'
import { lazyZodSchema } from '../../../src/shared/schema/lazy-zod-schema'
import { resolveMobileDeviceLabel } from '../host-credentials/mobile-device-label'
import { encodeBase64Bytes } from '../transport/encryption/base64-byte-codec'
import { generateKeyPair } from '../transport/encryption/e2ee'
import { ComputerKeys } from './computers/computer-keys'
import type { PhoneSession, SignInAttempt } from './phone-account-store'
import { askService, type ServiceAnswer } from './service-request'
import { PHONE_PROFILE_ID, SIGN_IN_RETURN_ADDRESS } from './sign-in-page'

// A new phone shows no way to sign in until this answers.
const OPEN_TIMEOUT_MS = 3_000
// The service locks the account before it answers.
const DELETION_TIMEOUT_MS = 60_000

const SessionAnswer = lazyZodSchema(() =>
  z.object({
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1),
    expiresAt: z.number(),
    cloud: z.object({ userId: z.string().min(1), email: z.string().min(1) }),
    phonePass: z.object({ token: z.string(), expiresAt: z.number() }).optional(),
    computerKeys: ComputerKeys.optional().catch(undefined)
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
  const { accessToken, refreshToken, expiresAt, cloud, phonePass, computerKeys } = session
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
    phonePass,
    computerKeys
  }
}

/** The sign-in service's routes for a phone. Nothing here logs: every body and address holds a secret. */
export function signInService(serviceUrl: string) {
  const call = (
    path: string,
    body?: object,
    options?: { timeoutMs?: number; accessToken?: string }
  ) => askService(`${serviceUrl}/v1/desktop/${path}`, { body, ...options })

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

    /** Null for any answer that is not clearly the keys; `refused`: not with this token. */
    async computerKeys(accessToken: string): Promise<ComputerKeys | 'refused' | null> {
      const { status, body } = await call('computer-keys', undefined, { accessToken })
      const keys = status === 200 && ComputerKeys.safeParse(body).data
      return status === 401 ? 'refused' : keys || null
    },

    /** Asks what stops the deletion, or starts it. */
    deletion: (accessToken: string, start?: { email: string; refreshToken: string }) =>
      call('account/deletion', start, { accessToken, timeoutMs: DELETION_TIMEOUT_MS })
  }
}

export type SignInService = ReturnType<typeof signInService>
