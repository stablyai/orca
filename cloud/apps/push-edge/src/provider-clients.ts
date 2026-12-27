import type { EdgeProviderTokens } from '@orca-cloud/push-contract/edge-link-messages'
import { ApnsClient } from '../../push/src/providers/apns/apns-client'
import { createFcmFetchTransport, FcmClient } from '../../push/src/providers/fcm/fcm-client'
import { providerRetryAfter } from '../../push/src/providers/provider-retry-delay'
import type { Env } from './env'
import type { ProviderCall, ProviderReply } from './provider-request'

const TOKEN_CACHE_MS = 60_000
// Longer than the callee's own limits; only for a callee that is gone.
const CALL_TIMEOUT_MS = 12_000

async function orTimeout<T>(call: Promise<T>): Promise<T> {
  const answer = await Promise.race([call, scheduler.wait(CALL_TIMEOUT_MS)])
  if (answer === undefined) {
    throw new Error('call_timeout')
  }
  return answer as T
}

// The gateway's own clients and message bodies, with the shared tokens.
export function createProviderClients(
  env: Env,
  post: (call: ProviderCall) => Promise<ProviderReply>
): { apns: ApnsClient; fcm: FcmClient } {
  let cached: { tokens: EdgeProviderTokens; until: number } | null = null
  const tokens = async (rejected?: string): Promise<EdgeProviderTokens> => {
    if (!cached || rejected !== undefined || Date.now() >= cached.until) {
      const keeper = env.PROVIDER_TOKENS.get(env.PROVIDER_TOKENS.idFromName('shared'))
      const fresh = await orTimeout(keeper.get(rejected))
      cached = { tokens: fresh, until: Date.now() + TOKEN_CACHE_MS }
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
      const reply = await orTimeout(
        post({
          url: `${env.APNS_ORIGIN ?? `https://${host}`}${path}`,
          headers: { ...headers, 'content-type': 'application/json' },
          body
        })
      )
      if (reply.status === 403 && /ProviderToken/.test(reply.body)) {
        await tokens(headers.authorization?.slice('bearer '.length))
        // Thrown, so the alert is retried with the new token instead of dropped.
        throw new Error('apns_provider_token')
      }
      const retryAfterMs = providerRetryAfter(reply.retryAfter ?? undefined)
      return {
        status: reply.status,
        body: reply.body,
        ...(retryAfterMs !== undefined && { retryAfterMs })
      }
    }
  })
  const sendFcm = createFcmFetchTransport(async (input, init) => {
    const { status, body, retryAfter } = await orTimeout(
      post({
        url: String(input).replace(
          'https://fcm.googleapis.com',
          env.FCM_ORIGIN ?? 'https://fcm.googleapis.com'
        ),
        headers: init?.headers as Record<string, string>,
        body: String(init?.body)
      })
    )
    return new Response(body, { status, headers: retryAfter ? { 'retry-after': retryAfter } : {} })
  })
  const fcm = new FcmClient({
    projectId: env.FCM_PROJECT_ID,
    accessToken: async () => (await tokens()).fcm.token,
    transport: async (request) => {
      const response = await sendFcm(request)
      if (response.status === 401) {
        await tokens(request.accessToken)
        throw new Error('fcm_access_token')
      }
      return response
    }
  })
  return { apns, fcm }
}
