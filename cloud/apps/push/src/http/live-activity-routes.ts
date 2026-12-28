import {
  LiveActivityBootstrapSchema,
  LiveActivityContributionSchema
} from '@orca-cloud/push-contract/live-activity-messages'
import type { Hono, MiddlewareHandler } from 'hono'
import type { LiveActivityOverviewStore } from '../delivery/live-activity-overview-store.js'
import type { PushVariables } from '../push-server.js'

/** The caller mounts IP limits and the bearer session on these paths first. */
export function registerLiveActivityRoutes(
  app: Hono<{ Variables: PushVariables }>,
  limitBody: MiddlewareHandler,
  store: LiveActivityOverviewStore,
  apnsConfigured: boolean
): void {
  app.post('/v1/live-activities/register', limitBody, async (context) => {
    const body = LiveActivityBootstrapSchema.safeParse(await context.req.json().catch(() => null))
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    if (!apnsConfigured) {
      return context.json({ error: 'apns_not_configured' }, 503)
    }
    const registered = await store.register(context.get('hostFingerprint'), body.data)
    return context.json({ registered })
  })

  app.post('/v1/live-activities/send', limitBody, async (context) => {
    const body = LiveActivityContributionSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    if (!apnsConfigured) {
      return context.json({ error: 'apns_not_configured' }, 503)
    }
    const status = await store.contribute(context.get('hostFingerprint'), body.data)
    return context.json({ status })
  })
}
