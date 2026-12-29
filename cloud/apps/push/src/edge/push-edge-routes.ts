import {
  EdgeCountersSchema,
  EdgeProviderTokensRequestSchema,
  EdgeReceiptQuerySchema,
  type EdgeCounters,
  type EdgeProviderTokens
} from '@orca-cloud/push-contract/edge-link-messages'
import { Hono } from 'hono'
import type { ApnsCredentials } from '../config.js'
import type { DurablePushStore } from '../delivery/durable-push-store.js'
import { ApnsAuthenticationToken } from '../providers/apns/apns-authentication-token.js'
import type { FcmTokenGrant } from '../providers/fcm/fcm-access-token.js'
import type { PushEdgeLink } from './push-edge-link.js'

// Shorter than the edge waits for the whole answer, so a hanging Google still leaves it Apple's token.
const FCM_TOKEN_TIMEOUT_MS = 5000

type PushEdgeRoutes = {
  link: PushEdgeLink
  apns: ApnsCredentials | undefined
  fcmToken: FcmTokenGrant
  store: DurablePushStore
  onCounters: (counters: EdgeCounters) => void
  now: () => number
}

async function orNull<T>(grant: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), FCM_TOKEN_TIMEOUT_MS)
  })
  try {
    return await Promise.race([grant.catch(() => null), timeout])
  } finally {
    clearTimeout(timer)
  }
}

// Called only by the push edge. The provider keys stay here: the edge gets an Apple token good for
// an hour, and a Google token that can only send messages.
export function pushEdgeRoutes({
  link,
  apns,
  fcmToken,
  store,
  onCounters,
  now
}: PushEdgeRoutes): Hono {
  const routes = new Hono()
  routes.use('*', async (context, next) => {
    if (!(await link.authorizes(context.req.header('authorization')))) {
      return context.json({ error: 'not_found' }, 404)
    }
    await next()
  })
  routes.post('/provider-tokens', async (context) => {
    const request = EdgeProviderTokensRequestSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!request.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    const issuedAt = now()
    // Always newly signed. The edge asks about twice an hour and shares one token among its shards.
    const token = apns && new ApnsAuthenticationToken(apns, () => issuedAt).value()
    return context.json({
      apns: token ? { token, issuedAt } : null,
      fcm: await orNull(fcmToken({ forceRefresh: request.data.rejected === 'fcm' }))
    } satisfies EdgeProviderTokens)
  })
  routes.post('/receipts/covers', async (context) => {
    const query = EdgeReceiptQuerySchema.safeParse(await context.req.json().catch(() => null))
    if (!query.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    const { receiptId, recipient, silent } = query.data
    return context.json({ covered: await store.covers(receiptId, recipient, !silent) })
  })
  routes.post('/counters', async (context) => {
    const counters = EdgeCountersSchema.safeParse(await context.req.json().catch(() => null))
    if (!counters.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    onCounters(counters.data)
    return context.json({ ok: true })
  })
  return routes
}
