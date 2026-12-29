import { lookUpAdmittedSession } from './http/admitted-session-lookup.js'
import { PushAuthAdmission } from './http/push-auth-admission.js'
import { createAdaptorServer } from '@hono/node-server'
import { PUSH_LIMITS } from '@orca-cloud/push-contract/push-limits'
import { PushDeviceRegistrationRequestSchema } from '@orca-cloud/push-contract/device-registration-messages'
import {
  PushHostChallengeRequestSchema,
  PushHostSessionRequestSchema
} from '@orca-cloud/push-contract/host-auth-messages'
import {
  PushSendRequestSchema,
  pushReceiptHints,
  type PushSendResult
} from '@orca-cloud/push-contract/send-messages'
import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { ApnsAuthenticationToken } from './providers/apns/apns-authentication-token.js'
import { ApnsClient } from './providers/apns/apns-client.js'
import {
  createApnsHttp2Transport,
  type ApnsTransport
} from './providers/apns/apns-http2-transport.js'
import {
  clientIpRateLimit,
  ClientIpRateLimiter,
  readClientIp
} from './http/client-ip-rate-limit.js'
import { AlertTextMemory } from './delivery/alert-text-memory.js'
import { HostPacedPushStore } from './delivery/host-paced-push-store.js'
import { DurablePushWorker } from './delivery/durable-push-worker.js'
import type { PushConfig } from './config.js'
import { PushDeviceRegistryStore } from './devices/device-registry-store.js'
import {
  createFcmAccessTokenProvider,
  createFcmTokenGrant,
  type FcmTokenGrant
} from './providers/fcm/fcm-access-token.js'
import {
  createFcmFetchTransport,
  FcmClient,
  type FcmTransport
} from './providers/fcm/fcm-client.js'
import { PushHostChallengeStore } from './host-auth/host-challenge-store.js'
import { PushHostSessionStore } from './host-auth/host-session-store.js'
import type { CloudDatabase as PushDatabase } from '@orca-cloud/cloud-database/cloud-database'
import { PushDispatcher } from './delivery/push-dispatcher.js'
import { PushEdgeLink } from './edge/push-edge-link.js'
import { pushEdgeRoutes } from './edge/push-edge-routes.js'
import { PushObservability } from './push-observability.js'
import {
  reserveRequestConnection,
  reserveSessionConnection
} from './database/push-background-database.js'
import { createPushReadiness } from './http/push-readiness.js'
import { answerRequestError } from './http/push-request-error.js'
import { PushRequestDrain } from './http/push-request-drain.js'
import { registerLiveActivityRoutes } from './http/live-activity-routes.js'
import { LiveActivityOverviewStore } from './delivery/live-activity-overview-store.js'
import { LiveActivityOverviewWorker } from './delivery/live-activity-overview-worker.js'

export type PushServerOptions = {
  now?: () => number
  apnsTransport?: ApnsTransport
  fcmTransport?: FcmTransport
  fcmAccessToken?: () => Promise<string>
  fcmTokenGrant?: FcmTokenGrant
  edgeFetch?: typeof fetch
}

export type PushVariables = { hostFingerprint: string; onEdge: boolean }

export function readBearer(header: string | undefined): string | null {
  if (!header) return null
  const [scheme, ...rest] = header.split(' ')
  const token = rest.join(' ').trim()
  return scheme?.toLowerCase() === 'bearer' && token.length > 0 ? token : null
}

// Enforce Hono’s body limit: Content-Length misses chunked bodies that req.json would fully buffer.
const limitBody = bodyLimit({
  maxSize: PUSH_LIMITS.maxHttpBodyBytes,
  onError: (context) => context.json({ error: 'request_too_large' }, 413)
})

export function createPushServer(
  config: PushConfig,
  database: PushDatabase,
  options: PushServerOptions = {}
) {
  const now = options.now ?? Date.now
  const observability = new PushObservability()
  const shared = reserveSessionConnection(database, config.databasePoolMax)
  const challenges = new PushHostChallengeStore(shared, config.publicUrl, now)
  const sessions = new PushHostSessionStore(database, now)
  const devices = new PushDeviceRegistryStore(shared, now)
  const backgroundDatabase = reserveRequestConnection(shared, config.databasePoolMax)
  const deliveryStore = new HostPacedPushStore(
    shared,
    now,
    backgroundDatabase,
    new AlertTextMemory()
  )
  const apnsTransport = options.apnsTransport ?? (config.apns ? createApnsHttp2Transport() : null)
  const apnsToken = config.apns && new ApnsAuthenticationToken(config.apns, now)
  const apns =
    apnsToken && apnsTransport
      ? new ApnsClient({
          topic: config.apnsTopic,
          providerToken: () => apnsToken.value(),
          transport: apnsTransport,
          now
        })
      : null
  const liveActivityStore = new LiveActivityOverviewStore(shared, now)
  const overviewWorker = new LiveActivityOverviewWorker(
    new LiveActivityOverviewStore(backgroundDatabase, now),
    apns
  )
  const edge =
    config.edge &&
    new PushEdgeLink(config.edge, {
      now,
      ...(options.edgeFetch && { fetchImpl: options.edgeFetch }),
      onUnavailable: () => observability.record('edge_unavailable')
    })
  const dispatcher = new PushDispatcher({
    devices,
    ...(edge && { edgeCovers: (query) => edge.covers(query) }),
    ...(apns && { apns }),
    fcm: new FcmClient({
      now,
      projectId: config.fcmProjectId,
      accessToken: options.fcmAccessToken ?? createFcmAccessTokenProvider(),
      transport: options.fcmTransport ?? createFcmFetchTransport()
    }),
    onOutcome: (status) =>
      observability.record(
        status === 'sent' ? 'delivery_sent' : status === 'dead' ? 'delivery_dead' : 'delivery_error'
      )
  })
  const worker = new DurablePushWorker(deliveryStore, dispatcher, {
    now,
    onRetry: () => observability.record('delivery_retry'),
    onLate: () => observability.record('delivery_late')
  })
  const ready = createPushReadiness(database, { now })
  const unauthenticatedIps = new ClientIpRateLimiter({ now })
  const limitUnauthenticatedIp = clientIpRateLimit(unauthenticatedIps, {
    trustedProxyHops: config.trustedProxyHops,
    onLimited: () => observability.record('ip_rate_limited')
  })
  const limitAuthenticatedIp = clientIpRateLimit(
    new ClientIpRateLimiter({
      now,
      capacity: PUSH_LIMITS.authenticatedRequestsPerMinutePerIp
    }),
    {
      trustedProxyHops: config.trustedProxyHops,
      onLimited: () => observability.record('ip_rate_limited')
    }
  )
  const authAdmission = new PushAuthAdmission()
  const invalidBearerIps = new ClientIpRateLimiter({ now })
  const authenticatedHosts = new ClientIpRateLimiter({
    now,
    capacity: PUSH_LIMITS.authenticatedRequestsPerMinutePerHost
  })
  const app = new Hono<{ Variables: PushVariables }>()
  const requestDrain = new PushRequestDrain()
  app.use('*', requestDrain.middleware)
  app.onError(answerRequestError(observability))

  app.get('/health', (context) =>
    context.json({ ok: true, pushProtocol: 1, deliveryProtocol: 2, mode: config.mode })
  )
  app.get('/ready', limitUnauthenticatedIp, async (context) =>
    (await ready())
      ? context.json({ ok: true })
      : context.json({ error: 'dependency_unavailable' }, 503)
  )

  if (config.mode === 'validation') {
    app.use('*', async (context) => context.json({ error: 'validation_only' }, 503))
  }

  const bearerSession: MiddlewareHandler<{ Variables: PushVariables }> = async (context, next) => {
    const ip = readClientIp(context, config.trustedProxyHops)
    if (!invalidBearerIps.available(ip)) return context.json({ error: 'rate_limited' }, 429)
    const bearer = readBearer(context.req.header('authorization'))
    if (!bearer) {
      invalidBearerIps.allow(ip)
      return context.json({ error: 'invalid_token' }, 401)
    }
    const edgeSession = (await edge?.readSession(bearer)) ?? null
    const session =
      edgeSession ??
      (await lookUpAdmittedSession(
        { sessions, admission: authAdmission, invalidBearerIps },
        bearer,
        ip
      ))
    if (!session) {
      context.header('Retry-After', '1')
      return context.json({ error: 'busy' }, 503)
    }
    if (!session.ok) {
      return context.json(
        { error: session.reason === 'session_expired' ? 'session_expired' : 'invalid_token' },
        401
      )
    }
    if (!authenticatedHosts.allow(session.hostFingerprint))
      return context.json({ error: 'rate_limited' }, 429)
    context.set('hostFingerprint', session.hostFingerprint)
    context.set('onEdge', edgeSession !== null)
    await next()
  }
  // `/v1/devices/*` matches `/v1/devices` itself; a second registration for the
  // bare path would run both middlewares twice on it.
  app.use('/v1/devices/*', limitAuthenticatedIp, bearerSession)
  app.use('/v1/send', limitAuthenticatedIp, bearerSession)
  app.use('/v1/live-activities/send', limitAuthenticatedIp, bearerSession)
  app.use('/v1/live-activities/register', limitAuthenticatedIp, bearerSession)

  registerLiveActivityRoutes(app, limitBody, liveActivityStore, apns !== null)

  app.post('/v1/host/challenge', limitUnauthenticatedIp, limitBody, async (context) => {
    const body = PushHostChallengeRequestSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) return context.json({ error: 'invalid_request' }, 400)
    const issued = await challenges.issue(body.data.hostPublicKeyB64)
    if (!issued) {
      observability.record('challenge_rejected')
      return context.json({ error: 'invalid_request' }, 400)
    }
    observability.record('challenge_issued')
    const { hostFingerprint: _bound, ...response } = issued
    return context.json(response)
  })

  app.post('/v1/host/session', limitUnauthenticatedIp, limitBody, async (context) => {
    const body = PushHostSessionRequestSchema.safeParse(await context.req.json().catch(() => null))
    if (!body.success) return context.json({ error: 'invalid_request' }, 400)
    const verification = await challenges.verify(body.data.challengeId, body.data.proofB64)
    if (!verification.ok) {
      observability.record('session_rejected')
      return context.json(
        {
          error: verification.reason === 'unknown_challenge' ? 'invalid_challenge' : 'invalid_proof'
        },
        401
      )
    }
    observability.record('session_issued')
    const { hostFingerprint } = verification
    const edgeSession = await edge?.openSession(hostFingerprint, () =>
      devices.exportForEdge(hostFingerprint)
    )
    if (edgeSession) {
      observability.record('session_edge')
      return context.json(edgeSession)
    }
    return context.json(await sessions.create(hostFingerprint))
  })

  app.post('/v1/devices', limitBody, async (context) => {
    const body = PushDeviceRegistrationRequestSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) return context.json({ error: 'invalid_request' }, 400)
    const registered = await devices.upsert({
      hostFingerprint: context.get('hostFingerprint'),
      deviceId: body.data.deviceId,
      platform: body.data.platform,
      token: body.data.token,
      ...(body.data.apnsEnvironment === undefined
        ? {}
        : { apnsEnvironment: body.data.apnsEnvironment })
    })
    if (!registered.ok) {
      observability.record('device_rejected')
      return context.json({ error: 'too_many_devices' }, 409)
    }
    if (context.get('onEdge')) {
      const host = context.get('hostFingerprint')
      for (const device of await devices.exportForEdge(host, registered.registrationId)) {
        if (!(await edge?.putDevice(host, device))) {
          return context.json({ error: 'session_expired' }, 401)
        }
      }
    }
    observability.record('device_registered')
    return context.json({ registrationId: registered.registrationId })
  })

  app.delete('/v1/devices/:registrationId', async (context) => {
    const hostFingerprint = context.get('hostFingerprint')
    const registrationId = context.req.param('registrationId')
    // Told of every delete, and first: a host that has left the edge can still have alerts queued there.
    const onEdge = context.get('onEdge')
    if (onEdge && !(await edge?.deleteDevice(hostFingerprint, registrationId))) {
      return context.json({ error: 'session_expired' }, 401)
    }
    const deleted = await devices.deleteOwned(hostFingerprint, registrationId)
    if (!onEdge) {
      void edge?.deleteDeviceEventually(hostFingerprint, registrationId)
    }
    if (!deleted) return context.json({ error: 'not_found' }, 404)
    observability.record('device_deleted')
    return context.body(null, 204)
  })

  app.get('/v1/devices', async (context) =>
    context.json({ devices: await devices.list(context.get('hostFingerprint')) })
  )

  if (edge) {
    app.route(
      '/internal',
      pushEdgeRoutes({
        link: edge,
        apns: config.apns,
        fcmToken: options.fcmTokenGrant ?? createFcmTokenGrant(),
        store: deliveryStore,
        onCounters: (counters) => observability.recordEdge(counters),
        now
      })
    )
  }

  app.post('/v1/send', limitBody, async (context) => {
    const body = PushSendRequestSchema.safeParse(await context.req.json().catch(() => null))
    if (!body.success) return context.json({ error: 'invalid_request' }, 400)
    const hostFingerprint = context.get('hostFingerprint')
    const owned = await devices.findOwned(hostFingerprint, body.data.registrationIds)
    const results: PushSendResult[] = []
    const hints = pushReceiptHints(
      context.req.header('x-orca-push-receipts'),
      body.data.registrationIds.length
    )
    for (const [index, registrationId] of body.data.registrationIds.entries()) {
      const device = owned.get(registrationId)
      if (!device) {
        observability.record('send_error')
        results.push({ registrationId, status: 'error' })
        continue
      }
      if (device.dead) {
        observability.record('send_dead')
        results.push({ registrationId, status: 'dead' })
        continue
      }
      const result = await deliveryStore.accept(
        hostFingerprint,
        registrationId,
        body.data.notification,
        hints[index]
      )
      observability.record(`send_${result.status}`)
      results.push(result)
    }
    if (results.some((result) => result.status === 'queued')) worker.wake()
    return context.json({ results })
  })

  return {
    app,
    requestDrain,
    server: createAdaptorServer(app),
    challenges,
    sessions,
    devices,
    deliveryStore,
    unauthenticatedIps,
    worker,
    overviewWorker,
    liveActivityStore,
    observability,
    ready,
    closeTransports: (): void => {
      if (apnsTransport && 'close' in apnsTransport) {
        ;(apnsTransport as { close: () => void }).close()
      }
    }
  }
}
