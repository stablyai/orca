import {
  RELAY_MAX_CELL_CONNECTION_UNOBSERVED_BOUND,
  relayCellAdmissionBounds
} from '@orca-cloud/relay-contract/admission-budgets'
import { RELAY_DEFAULT_REGION, RelayRegionSchema } from '@orca-cloud/relay-contract/relay-regions'
import { z } from 'zod'
import { RELAY_MAX_CELL_CAPACITY_REQUESTS } from '../config.js'
import { stagingAsiaProofMembership } from '../cell/admission/staging-asia-proof-admission.js'
import {
  RelayCellConnectionHardCapSchema,
  CellIdSchema,
  CellAdmissionStateSchema,
  isCanonicalRelayOrigin
} from './cell-request-schemas.js'
import type { PostDirectorAdmin } from './director-admin-post.js'
import type { RelayAppOperations } from './relay-app-operations.js'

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
    expectedMembershipSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    membership: AdmissionSelectorMembershipSchema,
    // Deploy director before callers: old callers omit this safely, but old strict directors reject it with 400 before isolation/MUTATION_STARTED, leaving hosts pinned.
    rollIsolatedCells: z.array(CellIdSchema).max(256).optional()
  })
  .strict()
  .refine((value) => value.expectedGeneration > 0 || value.expectedMembershipSha256 !== undefined)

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
            capacityRequests: z.number().int().positive().max(RELAY_MAX_CELL_CAPACITY_REQUESTS),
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
  .object({
    v: z.literal(1),
    cellId: CellIdSchema,
    admitMode: z.enum(['db', 'reserve']).optional()
  })
  .strict()

const AdminCellStateSchema = z.union([
  z.object({ v: z.literal(1), cellId: CellIdSchema, enabled: z.boolean() }).strict(),
  z.object({ v: z.literal(1), cellId: CellIdSchema, state: CellAdmissionStateSchema }).strict()
])

export function registerCellAdmissionRoutes(
  postDirectorAdmin: PostDirectorAdmin,
  operations: Pick<RelayAppOperations, 'assignments'>
): void {
  postDirectorAdmin(
    '/v1/admin/admission-selector/apply',
    AdminAdmissionSelectorApplySchema,
    async (body) => {
      const result = await operations.assignments.applyCellAdmissionSelector(body)
      return { v: 1, ...result }
    }
  )
  postDirectorAdmin(
    '/v1/admin/admission-selector/apply-staging-asia-proof',
    AdminStagingAsiaProofAdmissionApplySchema,
    async (body) => {
      const current = await operations.assignments.inspectCellAdmissionSelector()
      const result = await operations.assignments.applyCellAdmissionSelector({
        attemptId: body.attemptId,
        expectedGeneration: body.expectedGeneration,
        membership: stagingAsiaProofMembership(current.selector.membership, body.state)
      })
      return { v: 1, ...result }
    }
  )
  postDirectorAdmin(
    '/v1/admin/admission-selector/status',
    AdminAdmissionSelectorStatusSchema,
    async (body) => {
      const result = await operations.assignments.inspectCellAdmissionSelector(body.attemptId)
      return { v: 1, ...result }
    }
  )
  postDirectorAdmin(
    '/v1/admin/admission-selector/add-migration-cells',
    AdminAdmissionSelectorAddMigrationCellsSchema,
    async (body) => {
      const result = await operations.assignments.addMigrationCells({
        attemptId: body.attemptId,
        expectedGeneration: body.expectedGeneration,
        cells: body.cells.map((cell) => ({
          id: cell.cellId,
          url: cell.cellUrl,
          capacityRequests: cell.capacityRequests,
          region: cell.region,
          connectionHardCap: cell.connectionHardCap,
          connectionUnobservedBound: cell.connectionUnobservedBound
        }))
      })
      return { v: 1, ...result }
    }
  )
  postDirectorAdmin('/v1/admin/cell-state', AdminCellStateSchema, async (body) => {
    await operations.assignments.setCellAdmissionState(
      body.cellId,
      'state' in body ? body.state : body.enabled ? 'general' : 'existing-only'
    )
    return { ok: true }
  })
  // Read without admitMode; writes feed every sweep and refuse reserve during open drain/migration/rehome flows.
  postDirectorAdmin('/v1/admin/cell-admit-mode', AdminCellAdmitModeSchema, async (body) => {
    if (body.admitMode) {
      const before = await operations.assignments.cellAdmitMode(body.cellId)
      await operations.assignments.setCellAdmitMode(body.cellId, body.admitMode)
      // The sweeps' switch: every write is on the record, the break-glass flip included.
      console.warn(
        JSON.stringify({
          event: 'orca_relay_cell_admit_mode_recorded',
          cellId: body.cellId,
          from: before.admitMode,
          to: body.admitMode
        })
      )
    }
    return {
      v: 1,
      cellId: body.cellId,
      ...(await operations.assignments.cellAdmitMode(body.cellId)),
      // The break-glass flip refuses a cell that is still heartbeating.
      heartbeatFresh: await operations.assignments.cellHeartbeatFresh(body.cellId)
    }
  })
}
