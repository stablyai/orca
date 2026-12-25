import type { Hono } from 'hono'
import { z } from 'zod'
import type { RelayConfig } from '../config.js'
import { probeRegionalRehomeTrust } from '../assignment/regional-rehome/regional-rehome-trust-probe.js'
import { type RejectAdminOperation, requestTooLarge } from './admin-operation-rejection.js'
import type { RelayAppEnv, RelayAppOperations } from './relay-app-operations.js'

const RegionalRehomeControlSchema = z
  .discriminatedUnion('action', [
    z.object({ v: z.literal(1), action: z.literal('inspect') }).strict(),
    z
      .object({
        v: z.literal(1),
        action: z.literal('apply'),
        expectedGeneration: z.number().int().nonnegative(),
        enabled: z.boolean(),
        notBefore: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        ratePerMinute: z.number().int().min(1).max(120),
        preferenceMaxAgeMs: z
          .number()
          .int()
          .min(60_000)
          .max(30 * 24 * 60 * 60_000),
        hostCooldownMs: z
          .number()
          .int()
          .min(60_000)
          .max(30 * 24 * 60 * 60_000),
        drainGraceMs: z
          .number()
          .int()
          .min(60_000)
          .max(60 * 60_000),
        confirmation: z.enum(['ENABLE_REGIONAL_REHOMING', 'DISABLE_REGIONAL_REHOMING'])
      })
      .strict()
  ])
  .superRefine((value, context) => {
    if (value.action !== 'apply') {
      return
    }
    const expected = value.enabled ? 'ENABLE_REGIONAL_REHOMING' : 'DISABLE_REGIONAL_REHOMING'
    if (value.confirmation !== expected) {
      context.addIssue({ code: 'custom', message: 'confirmation does not match state' })
    }
  })

const RegionalRehomeTrustProbeSchema = z
  .object({
    v: z.literal(1),
    sourceCellId: z.string().min(1).max(128),
    sourceCellIncarnation: z.string().uuid()
  })
  .strict()

export function registerRegionalRehomeRoutes(
  app: Hono<RelayAppEnv>,
  config: RelayConfig,
  operations: Pick<RelayAppOperations, 'assignments' | 'regionalRehomeSafetySnapshot'>,
  {
    regionalRehomeIdentityToken,
    regionalRehomeFetch,
    rejectAdminOperation
  }: {
    regionalRehomeIdentityToken: (audience: string) => Promise<string>
    regionalRehomeFetch: typeof fetch
    rejectAdminOperation: RejectAdminOperation
  }
): void {
  app.get('/v1/admin/regional-rehome-preview', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    const preview = await operations.assignments.previewRegionalRehomeEligibility(
      operations.regionalRehomeSafetySnapshot?.()
    )
    const outcomes = await operations.assignments.regionCorrectionOutcomes()
    return context.json({ v: 1, preview, outcomes })
  })
  app.post('/v1/admin/regional-rehome-control', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    const adminIdentity = context.get('adminIdentity')
    if (!adminIdentity) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = RegionalRehomeControlSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    if (body.data.action === 'inspect') {
      const control = await operations.assignments.inspectRegionalRehomeControl()
      return context.json({ v: 1, control })
    }
    if (adminIdentity !== 'deploy') {
      return context.json({ error: 'insufficient_permission' }, 403)
    }
    try {
      const control = await operations.assignments.applyRegionalRehomeControl(body.data)
      return context.json({ v: 1, control })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/regional-rehome-trust-probe', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = RegionalRehomeTrustProbeSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    if (!config.rehomeAudience || !config.rehomeDirectorServiceAccount) {
      return context.json({ error: 'regional_rehome_trust_not_configured' }, 409)
    }
    try {
      // Runtime rows only, which a reserve-mode cell heartbeats as a database one does.
      const { status: source } = await operations.assignments.reserveAwareCellDeploymentStatus(
        body.data.sourceCellId
      )
      // Any cell that can be drained can be a rehome source, in either
      // direction, so the probe is gated on the protocol and not on a region.
      if (
        !source.runtime ||
        source.runtime.cellIncarnation !== body.data.sourceCellIncarnation ||
        !source.runtime.ready ||
        !source.runtime.heartbeatFresh ||
        source.runtime.regionalRehomeProtocol < 1
      ) {
        throw new Error('regional_rehome_trust_probe_source_unavailable')
      }
      const result = await probeRegionalRehomeTrust({
        sourceCellUrl: source.cellUrl,
        sourceCellId: body.data.sourceCellId,
        sourceCellIncarnation: body.data.sourceCellIncarnation,
        audience: config.rehomeAudience,
        identityToken: regionalRehomeIdentityToken,
        fetch: regionalRehomeFetch
      })
      return context.json(result)
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
}
