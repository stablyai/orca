import {
  RELAY_MAX_CELL_CONNECTION_UNOBSERVED_BOUND,
  relayCellAdmissionBounds
} from '@orca-cloud/relay-contract/admission-budgets'
import { RELAY_DEFAULT_REGION, RelayRegionSchema } from '@orca-cloud/relay-contract/relay-regions'
import type { Hono } from 'hono'
import { z } from 'zod'
import { RELAY_MAX_CELL_CAPACITY_REQUESTS, type RelayConfig } from '../config.js'
import { stagingAsiaProofMembership } from '../cell/admission/staging-asia-proof-admission.js'
import { type RejectAdminOperation, requestTooLarge } from './admin-operation-rejection.js'
import {
  RelayCellConnectionHardCapSchema,
  CellIdSchema,
  CellAdmissionStateSchema,
  isCanonicalRelayOrigin
} from './cell-request-schemas.js'
import type { RelayAppEnv, RelayAppOperations } from './relay-app-operations.js'

const AdmissionSelectorAttemptIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/)

const AdmissionSelectorMembershipSchema = z
  .object({
    existingOnly: z.array(CellIdSchema).max(256),
    migrationOnly: z.array(CellIdSchema).max(256),
    general: z.array(CellIdSchema).max(256)
  })
  .strict()

const AdminAdmissionSelectorApplySchema = z
  .object({
    v: z.literal(1),
    attemptId: AdmissionSelectorAttemptIdSchema,
    expectedGeneration: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    expectedMembershipSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    membership: AdmissionSelectorMembershipSchema,
    // Deploy director before callers: old callers omit this safely, but old strict directors reject it with 400 before isolation/MUTATION_STARTED, leaving hosts pinned.
    rollIsolatedCells: z.array(CellIdSchema).max(256).optional()
  })
  .strict()
  .refine(
    (value) => value.expectedGeneration > 0 || value.expectedMembershipSha256 !== undefined
  )

const AdminStagingAsiaProofAdmissionApplySchema = z
  .object({
    v: z.literal(1),
    attemptId: AdmissionSelectorAttemptIdSchema,
    expectedGeneration: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    state: z.enum(['general', 'migration-only'])
  })
  .strict()

const AdminAdmissionSelectorStatusSchema = z
  .object({ v: z.literal(1), attemptId: AdmissionSelectorAttemptIdSchema.optional() })
  .strict()

const AdminAdmissionSelectorAddMigrationCellsSchema = z
  .object({
    v: z.literal(1),
    attemptId: AdmissionSelectorAttemptIdSchema,
    expectedGeneration: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    cells: z
      .array(
        z
          .object({
            cellId: CellIdSchema,
            cellUrl: z.string().url().max(2_048).refine(isCanonicalRelayOrigin),
            capacityRequests: z
              .number()
              .int()
              .positive()
              .max(RELAY_MAX_CELL_CAPACITY_REQUESTS),
            region: RelayRegionSchema.default(RELAY_DEFAULT_REGION),
            connectionHardCap: RelayCellConnectionHardCapSchema,
            connectionUnobservedBound: z
              .number()
              .int()
              .nonnegative()
              .max(RELAY_MAX_CELL_CONNECTION_UNOBSERVED_BOUND)
          })
          .strict()
          .superRefine((value, context) => {
            if (
              value.connectionUnobservedBound >
              relayCellAdmissionBounds(value.connectionHardCap).maxUnobservedBound
            ) {
              context.addIssue({
                code: 'custom',
                path: ['connectionUnobservedBound'],
                message: 'connection unobserved bound must leave ordinary admission capacity'
              })
            }
          })
      )
      .min(1)
      .max(128)
  })
  .strict()
  .refine(
    ({ cells }) =>
      new Set(cells.map(({ cellId }) => cellId)).size === cells.length &&
      new Set(cells.map(({ cellUrl }) => cellUrl)).size === cells.length
  )

const AdminCellAdmitModeSchema = z
  .object({ v: z.literal(1), cellId: CellIdSchema, admitMode: z.enum(['db', 'reserve']).optional() })
  .strict()

const AdminCellStateSchema = z.union([
  z.object({ v: z.literal(1), cellId: CellIdSchema, enabled: z.boolean() }).strict(),
  z.object({ v: z.literal(1), cellId: CellIdSchema, state: CellAdmissionStateSchema }).strict()
])

export function registerCellAdmissionRoutes(
  app: Hono<RelayAppEnv>,
  config: RelayConfig,
  operations: Pick<RelayAppOperations, 'assignments'>,
  rejectAdminOperation: RejectAdminOperation
): void {
  app.post('/v1/admin/admission-selector/apply', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminAdmissionSelectorApplySchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      const result = await operations.assignments.applyCellAdmissionSelector(body.data)
      return context.json({ v: 1, ...result })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/admission-selector/apply-staging-asia-proof', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminStagingAsiaProofAdmissionApplySchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      const current = await operations.assignments.inspectCellAdmissionSelector()
      const result = await operations.assignments.applyCellAdmissionSelector({
        attemptId: body.data.attemptId,
        expectedGeneration: body.data.expectedGeneration,
        membership: stagingAsiaProofMembership(current.selector.membership, body.data.state)
      })
      return context.json({ v: 1, ...result })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/admission-selector/status', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminAdmissionSelectorStatusSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      const result = await operations.assignments.inspectCellAdmissionSelector(
        body.data.attemptId
      )
      return context.json({ v: 1, ...result })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/admission-selector/add-migration-cells', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminAdmissionSelectorAddMigrationCellsSchema.safeParse(
      await context.req.json().catch(() => null)
    )
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      const result = await operations.assignments.addMigrationCells({
        attemptId: body.data.attemptId,
        expectedGeneration: body.data.expectedGeneration,
        cells: body.data.cells.map((cell) => ({
          id: cell.cellId,
          url: cell.cellUrl,
          capacityRequests: cell.capacityRequests,
          region: cell.region,
          connectionHardCap: cell.connectionHardCap,
          connectionUnobservedBound: cell.connectionUnobservedBound
        }))
      })
      return context.json({ v: 1, ...result })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  app.post('/v1/admin/cell-state', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminCellStateSchema.safeParse(await context.req.json().catch(() => null))
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      await operations.assignments.setCellAdmissionState(
        body.data.cellId,
        'state' in body.data
          ? body.data.state
          : body.data.enabled
          ? 'general'
          : 'existing-only'
      )
      return context.json({ ok: true })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
  // Read without admitMode; writes feed every sweep and refuse reserve during open drain/migration/rehome flows.
  app.post('/v1/admin/cell-admit-mode', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminCellAdmitModeSchema.safeParse(await context.req.json().catch(() => null))
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      if (body.data.admitMode) {
        const before = await operations.assignments.cellAdmitMode(body.data.cellId)
        await operations.assignments.setCellAdmitMode(body.data.cellId, body.data.admitMode)
        // The sweeps' switch: every write is on the record, the break-glass flip included.
        console.warn(
          JSON.stringify({
            event: 'orca_relay_cell_admit_mode_recorded',
            cellId: body.data.cellId,
            from: before.admitMode,
            to: body.data.admitMode
          })
        )
      }
      return context.json({
        v: 1,
        cellId: body.data.cellId,
        ...(await operations.assignments.cellAdmitMode(body.data.cellId)),
        // The break-glass flip refuses a cell that is still heartbeating.
        heartbeatFresh: await operations.assignments.cellHeartbeatFresh(body.data.cellId)
      })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
}
