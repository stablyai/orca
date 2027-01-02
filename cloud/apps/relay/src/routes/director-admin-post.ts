import type { Hono } from 'hono'
import type { z } from 'zod'
import type { RelayConfig } from '../config.js'
import { type RejectAdminOperation, requestTooLarge } from './admin-operation-rejection.js'
import type { RelayAppEnv } from './relay-app-operations.js'

export type PostDirectorAdmin = <Body>(
  // The admin middleware sets the identity under this prefix only.
  path: `/v1/admin/${string}`,
  schema: z.ZodType<Body>,
  run: (body: Body) => Promise<object>
) => void

/** Route files that get this instead of the app cannot register a route without its checks. */
export function createDirectorAdminPost(
  app: Hono<RelayAppEnv>,
  config: RelayConfig,
  rejectAdminOperation: RejectAdminOperation
): PostDirectorAdmin {
  return (path, schema, run) => {
    app.post(path, async (context) => {
      if (config.role !== 'director') {
        return context.json({ error: 'director_only' }, 404)
      }
      if (!context.get('adminIdentity')) {
        return context.json({ error: 'invalid_token' }, 401)
      }
      if (requestTooLarge(context.req.header('content-length'))) {
        return context.json({ error: 'request_too_large' }, 413)
      }
      const body = schema.safeParse(await context.req.json().catch(() => null))
      if (!body.success) {
        return context.json({ error: 'invalid_request' }, 400)
      }
      try {
        return context.json(await run(body.data))
      } catch (error) {
        return rejectAdminOperation(context, error, 409)
      }
    })
  }
}
