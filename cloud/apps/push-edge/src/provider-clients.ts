import type { EdgeProviderTokens } from '@orca-cloud/push-contract/edge-link-messages'
import { ApnsClient } from '../../push/src/providers/apns/apns-client'
import { createFcmFetchTransport, FcmClient } from '../../push/src/providers/fcm/fcm-client'
import { providerRetryAfter } from '../../push/src/providers/provider-retry-delay'
import type { Env } from './env'
import type { ProviderCall, ProviderReply } from './provider-request'

type Provider = keyof EdgeProviderTokens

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
  const cache = new Map<Provider, { token: string; until: number }>()
  const tokenFor = async (provider: Provider, rejected?: string): Promise<string> => {
    const cached = cache.get(provider)
    if (cached && rejected === undefined && Date.now() < cached.until) {
      return cached.token
    }
    const keeper = env.PROVIDER_TOKENS.get(env.PROVIDER_TOKENS.idFromName('shared'))
    const token = (await orTimeout(keeper.get(provider, rejected)))[provider]?.token
    if (!token) {
      // Not cached, so its alerts go out as soon as there is one.
      cache.delete(provider)
      throw new Error(`${provider}_token_unavailable`)
    }
    cache.set(provider, { token, until: Date.now() + TOKEN_CACHE_MS })
    return token
  }
  const apns = new ApnsClient({
    topic: env.APNS_TOPIC,
    providerToken: () => tokenFor('apns'),
    transport: async ({ host, path, headers, body }) => {
      const reply = await orTimeout(
        post({
          url: `${env.APNS_ORIGIN ?? `https://${host}`}${path}`,
          headers: { ...headers, 'content-type': 'application/json' },
          body
        })
      )
      if (reply.status === 403 && /ProviderToken/.test(reply.body)) {
        await tokenFor('apns', headers.authorization?.slice('bearer '.length))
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
    accessToken: () => tokenFor('fcm'),
    transport: async (request) => {
      const response = await sendFcm(request)
      if (response.status === 401) {
        await tokenFor('fcm', request.accessToken)
        throw new Error('fcm_access_token')
      }
      return response
    }
  })
  return { apns, fcm }
}
