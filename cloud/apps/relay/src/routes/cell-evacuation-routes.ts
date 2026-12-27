import type { Hono } from 'hono'
import { z } from 'zod'
import { isReadOnlyAdminIdentity } from '../authentication/admin-token-verifier.js'
import type { RelayConfig } from '../config.js'
import { isRelayDatabaseTransientError } from '../database/relay-database-transient-error.js'
import { type RejectAdminOperation, requestTooLarge } from './admin-operation-rejection.js'
import type { RelayAppEnv, RelayAppOperations } from './relay-app-operations.js'

const CellPairShape = {
  v: z.literal(1),
  sourceCellId: z.string().min(1).max(128),
  targetCellId: z.string().min(1).max(128)
} as const

const AdminCellEvacuateSchema = z
  .object({ ...CellPairShape, limit: z.number().int().min(1).max(100) })
  .strict()
  .refine((value) => value.sourceCellId !== value.targetCellId)

const AdminCellEvacuationCapacitySchema = z
  .object(CellPairShape)
  .strict()
  .refine((value) => value.sourceCellId !== value.targetCellId)

const AdminCellEvacuationStatusSchema = z
  .object({ ...CellPairShape, completeReady: z.boolean().default(false) })
  .strict()
  .refine((value) => value.sourceCellId !== value.targetCellId)

export function registerCellEvacuationRoutes(
  app: Hono<RelayAppEnv>,
  config: RelayConfig,
  operations: Pick<RelayAppOperations, 'assignments'>,
  rejectAdminOperation: RejectAdminOperation
): void {
  app.post('/v1/admin/evacuate-cell', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminCellEvacuateSchema.safeParse(await context.req.json().catch(() => null))
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      const started = await operations.assignments.startActiveCellEvacuations(
        body.data.sourceCellId,
        body.data.targetCellId,
        body.data.limit
      )
      return context.json({ v: 1, started })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/evacuation-capacity', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminCellEvacuationCapacitySchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      const capacity = await operations.assignments.cellEvacuationCapacity(
        body.data.sourceCellId,
        body.data.targetCellId
      )
      return context.json({ v: 1, ...capacity })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/evacuation-status', async (context) => {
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
    const body = AdminCellEvacuationStatusSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    if (body.data.completeReady && isReadOnlyAdminIdentity(adminIdentity)) {
      return context.json({ error: 'insufficient_permission' }, 403)
    }
    try {
      const status = await operations.assignments.cellEvacuationStatus(
        body.data.sourceCellId,
        body.data.targetCellId,
        body.data.completeReady
      )
      return context.json({ v: 1, ...status })
    } catch (error) {
      if (!isRelayDatabaseTransientError(error)) {
        throw error
      }
      return context.json({ error: 'database_temporarily_unavailable' }, 503)
    }
  })
}
