import type { EdgeProviderTokens } from '@orca-cloud/push-contract/edge-link-messages'
import { ApnsClient } from '../../push/src/providers/apns/apns-client'
import { createFcmFetchTransport, FcmClient } from '../../push/src/providers/fcm/fcm-client'
import { providerRetryAfter } from '../../push/src/providers/provider-retry-delay'
import type { Env } from './env'

const PROVIDER_TIMEOUT_MS = 10_000
const TOKEN_CACHE_MS = 60_000

// The gateway's own clients and message bodies, sending with fetch and the shared tokens.
export function createProviderClients(env: Env): { apns: ApnsClient; fcm: FcmClient } {
  let cached: { tokens: EdgeProviderTokens; until: number } | null = null
  const tokens = async (rejected?: string): Promise<EdgeProviderTokens> => {
    if (!cached || rejected !== undefined || Date.now() >= cached.until) {
      const keeper = env.PROVIDER_TOKENS.get(env.PROVIDER_TOKENS.idFromName('shared'))
      cached = { tokens: await keeper.get(rejected), until: Date.now() + TOKEN_CACHE_MS }
    }
    return cached.tokens
  }
  const apns = new ApnsClient({
    topic: env.APNS_TOPIC,
    providerToken: async () => {
      const token = (await tokens()).apns?.token
      if (!token) {
        throw new Error('apns_not_configured')
      }
      return token
    },
    transport: async ({ host, path, headers, body }) => {
      const response = await fetch(`${env.APNS_ORIGIN ?? `https://${host}`}${path}`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
      })
      const text = await response.text()
      if (response.status === 403 && /ProviderToken/.test(text)) {
        await tokens(headers.authorization?.slice('bearer '.length))
        // Thrown, so the alert is retried with the new token instead of dropped.
        throw new Error('apns_provider_token')
      }
      const retryAfterMs = providerRetryAfter(response.headers.get('retry-after') ?? undefined)
      return {
        status: response.status,
        body: text,
        ...(retryAfterMs !== undefined && { retryAfterMs })
      }
    }
  })
  // workerd refuses redirect: 'error'. Unfollowed, a redirect is an ordinary failed status.
  const sendFcm = createFcmFetchTransport((input, init) =>
    fetch(input as string, { ...(init as RequestInit), redirect: 'manual' })
  )
  const fcm = new FcmClient({
    projectId: env.FCM_PROJECT_ID,
    accessToken: async (options) =>
      (await tokens(options?.forceRefresh ? cached?.tokens.fcm.token : undefined)).fcm.token,
    transport: (request) =>
      sendFcm(
        env.FCM_ORIGIN
          ? { ...request, url: request.url.replace('https://fcm.googleapis.com', env.FCM_ORIGIN) }
          : request
      )
  })
  return { apns, fcm }
}
