import { RELAY_PROTOCOL_LIMITS } from '@orca-cloud/relay-contract/protocol-limits'
import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import {
  relayAdminIdentityMayAccess,
  type RelayAdminIdentity
} from '../authentication/admin-token-verifier.js'
import { CELL_RESERVE_ROUTE_PATHS } from '../cell/reservations/cell-reserve-routes.js'
import { readBearer } from '../authentication/relay-token-verifier.js'
import type { RelayAppEnv } from './relay-app-operations.js'

export function registerRequestMiddleware(
  app: Hono<RelayAppEnv>,
  verifyAdminIdentity: (token: string) => Promise<RelayAdminIdentity | null>
): void {
  // Content-Length checks alone miss chunked bodies, which req.json would buffer whole.
  const limitBody = bodyLimit({
    maxSize: RELAY_PROTOCOL_LIMITS.maxHttpBodyBytes,
    onError: (context) => context.json({ error: 'request_too_large' }, 413)
  })
  app.use('*', (context, next) =>
    CELL_RESERVE_ROUTE_PATHS.has(context.req.path) ? next() : limitBody(context, next)
  )
  app.use('/v1/admin/*', async (context, next) => {
    if (
      context.req.path === '/v1/admin/cell-heartbeat' ||
      context.req.path === '/v1/admin/cell-rehome-status' ||
      // Its own route checks the rehome identity; an admin check first would verify each poll twice.
      context.req.path === '/v1/admin/cell-seats'
    ) {
      return await next()
    }
    const bearer = readBearer(context.req.header('authorization'))
    if (!bearer) {
      return await next()
    }
    const identity = await verifyAdminIdentity(bearer)
    if (!identity) {
      return await next()
    }
    if (!relayAdminIdentityMayAccess(identity, context.req.path)) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    context.set('adminIdentity', identity)
    return await next()
  })
}
