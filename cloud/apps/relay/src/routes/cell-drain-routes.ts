import { IdleRegionalRehomeRequestSchema } from '@orca-cloud/relay-contract/idle-regional-rehome'
import type { Hono } from 'hono'
import { z } from 'zod'
import type { RelayConfig } from '../config.js'
import { isRegionalRehomeTrustProbe } from '../assignment/regional-rehome/regional-rehome-trust-probe.js'
import { readBearer } from '../authentication/relay-token-verifier.js'
import { type RejectAdminOperation, requestTooLarge } from './admin-operation-rejection.js'
import { RegionalRehomeSafetySchema } from './cell-request-schemas.js'
import type { RelayAppEnv, RelayAppOperations } from './relay-app-operations.js'

// Drain pace must fit the roll-step timeout, including its slowest same-cap wave.
export const DRAIN_PACE_WINDOW_MAX_MS = 20 * 60 * 1_000

const IdleRegionalRehomeCommandSchema = IdleRegionalRehomeRequestSchema.extend({
  cohortPercent: z.number().int().min(0).max(100),
  directorSafety: RegionalRehomeSafetySchema
})

const RegionalHostDrainSchema = z
  .object({
    v: z.literal(1),
    attemptId: z.string().uuid(),
    userId: z.string().min(1).max(256),
    relayHostId: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
    sourceCellId: z.string().min(1).max(128),
    sourceCellIncarnation: z.string().uuid(),
    sourceAssignmentEpoch: z.number().int().positive(),
    graceMs: z
      .number()
      .int()
      .nonnegative()
      .max(60 * 60 * 1000)
  })
  .strict()

export function registerCellDrainRoutes(
  app: Hono<RelayAppEnv>,
  config: RelayConfig,
  operations: Pick<
    RelayAppOperations,
    'drain' | 'idleRehome' | 'drainHost' | 'regionalRehomeTrustProbeHostExists' | 'cellIncarnation'
  >,
  {
    verifyRegionalRehomeToken,
    verifyRegionalRehomeRuntimeToken,
    regionalRehomeIdentityToken,
    rejectAdminOperation
  }: {
    verifyRegionalRehomeToken: (token: string) => Promise<boolean>
    verifyRegionalRehomeRuntimeToken: (token: string) => Promise<boolean>
    regionalRehomeIdentityToken: (audience: string) => Promise<string>
    rejectAdminOperation: RejectAdminOperation
  }
): void {
  app.post('/v1/admin/drain', async (context) => {
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    const body = z
      .object({
        v: z.literal(1),
        graceMs: z
          .number()
          .int()
          .nonnegative()
          .max(60 * 60 * 1000),
        // Spreads the drain sends, and so the re-dials, over this window.
        paceWindowMs: z.number().int().nonnegative().max(DRAIN_PACE_WINDOW_MAX_MS).optional()
      })
      .strict()
      .safeParse(await context.req.json().catch(() => null))
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    const paceWindowMs = body.data.paceWindowMs ?? 0
    operations.drain(body.data.graceMs, { paceWindowMs })
    return context.json({ ok: true, paceWindowMs })
  })
  app.post('/v1/admin/host-idle-rehome', async (context) => {
    if (config.role !== 'cell' || !operations.idleRehome) {
      return context.json({ error: 'cell_only' }, 404)
    }
    const bearer = readBearer(context.req.header('authorization'))
    if (!bearer || !(await verifyRegionalRehomeToken(bearer))) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = IdleRegionalRehomeCommandSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    if (
      body.data.sourceCellId !== config.cellId ||
      !operations.cellIncarnation ||
      body.data.sourceCellIncarnation !== operations.cellIncarnation
    ) {
      return context.json({ error: 'regional_rehome_source_generation_mismatch' }, 409)
    }
    try {
      return context.json({ v: 1, ...(await operations.idleRehome(body.data)) })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/host-drain', async (context) => {
    if (config.role !== 'cell' || !operations.drainHost) {
      return context.json({ error: 'cell_only' }, 404)
    }
    const bearer = readBearer(context.req.header('authorization'))
    if (!bearer || !(await verifyRegionalRehomeToken(bearer))) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = RegionalHostDrainSchema.safeParse(await context.req.json().catch(() => null))
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    if (
      body.data.sourceCellId !== config.cellId ||
      !operations.cellIncarnation ||
      body.data.sourceCellIncarnation !== operations.cellIncarnation
    ) {
      return context.json({ error: 'regional_rehome_source_generation_mismatch' }, 409)
    }
    try {
      const trustProbe = isRegionalRehomeTrustProbe(body.data)
      let sharedRuntimeIdentityRejected: true | undefined
      if (trustProbe) {
        const runtimeToken = await regionalRehomeIdentityToken(config.rehomeAudience!)
        if (
          !(await verifyRegionalRehomeRuntimeToken(runtimeToken)) ||
          (await verifyRegionalRehomeToken(runtimeToken))
        ) {
          throw new Error('regional_rehome_shared_runtime_rejection_not_proven')
        }
        if (
          !operations.regionalRehomeTrustProbeHostExists ||
          operations.regionalRehomeTrustProbeHostExists(body.data)
        ) {
          throw new Error('regional_rehome_trust_probe_host_not_absent')
        }
        sharedRuntimeIdentityRejected = true
      }
      const outcome = await operations.drainHost(body.data)
      return context.json({
        v: 1,
        outcome,
        ...(sharedRuntimeIdentityRejected ? { sharedRuntimeIdentityRejected } : {})
      })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
}
