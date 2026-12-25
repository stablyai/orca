import type { Hono } from 'hono'
import type { RelayConfig } from '../config.js'
import { type RejectAdminOperation, requestTooLarge } from './admin-operation-rejection.js'
import {
  AdminCellFenceAttemptPrepareSchema,
  AdminCellFencePlanSchema,
  AdminCellFenceAttemptUpdateSchema,
  AdminCellFenceOperationSchema,
  AdminCellFenceAttemptStatusSchema,
  AdminCellFenceLegacyAdoptionSchema,
  AdminCellFenceLegacyAdoptionCommitSchema,
  AdminCellFenceAttemptAbortSchema,
  AdminCellFenceAttestSchema,
  cellFenceAttemptEvidence
} from './cell-fence-schemas.js'
import type { RelayAppEnv, RelayAppOperations } from './relay-app-operations.js'

export function registerCellFenceRoutes(
  app: Hono<RelayAppEnv>,
  config: RelayConfig,
  operations: Pick<RelayAppOperations, 'assignments'>,
  rejectAdminOperation: RejectAdminOperation
): void {
  app.post('/v1/admin/cell-fence-adopt-legacy', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminCellFenceLegacyAdoptionSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      const expiresAt = await operations.assignments.adoptLegacyCellFence(
        body.data.cellId,
        body.data.cellIncarnation
      )
      return context.json({ v: 1, cellId: body.data.cellId, expiresAt })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/cell-fence-commit-legacy-adoption', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminCellFenceLegacyAdoptionCommitSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      await operations.assignments.commitLegacyCellFenceAdoption(
        body.data.cellId,
        body.data.cellIncarnation
      )
      return context.json({ v: 1, cellId: body.data.cellId, committed: true })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/cell-fence-attest', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminCellFenceAttestSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      const evidence = cellFenceAttemptEvidence(body.data)
      const result = await operations.assignments.attestCellFenceAttempt(
        evidence,
        body.data.gceOperation
      )
      return context.json({
        v: 1,
        cellId: body.data.cellId,
        expiresAt: result.expiresAt,
        attempt: result.attempt
      })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/cell-fence-attempt-prepare', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminCellFenceAttemptPrepareSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      const evidence = cellFenceAttemptEvidence(body.data)
      const attempt = await operations.assignments.prepareCellFenceAttempt(evidence)
      return context.json({ v: 1, attempt })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/cell-fence-attempt-start', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminCellFenceAttemptUpdateSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      const evidence = cellFenceAttemptEvidence(body.data)
      const result = await operations.assignments.startCellFenceApply(
        evidence,
        body.data.invocationId,
        body.data.invocationRequestReason
      )
      return context.json({ v: 1, ...result })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/cell-fence-attempt-plan', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminCellFencePlanSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      const evidence = cellFenceAttemptEvidence(body.data)
      const attempt = await operations.assignments.bindCellFencePlanGeneration(
        evidence,
        body.data.planObjectGeneration
      )
      return context.json({ v: 1, attempt })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/cell-fence-attempt-operation', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminCellFenceOperationSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      const evidence = cellFenceAttemptEvidence(body.data)
      const result = await operations.assignments.recordCellFenceOperation(
        evidence,
        body.data.invocationId,
        body.data.invocationRequestReason,
        body.data.gceOperation
      )
      return context.json({ v: 1, ...result })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/cell-fence-attempt-status', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminCellFenceAttemptStatusSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      const attempt = await operations.assignments.cellFenceAttempt(body.data.cellId)
      return context.json({ v: 1, attempt })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/cell-fence-attempt-abort', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminCellFenceAttemptAbortSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      const evidence = cellFenceAttemptEvidence(body.data)
      const attempt = await operations.assignments.abortCellFenceAttempt(evidence)
      return context.json({ v: 1, attempt })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
}
