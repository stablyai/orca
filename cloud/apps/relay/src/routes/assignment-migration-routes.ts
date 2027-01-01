import { z } from 'zod'
import type { PostDirectorAdmin } from './director-admin-post.js'
import type { RelayAppOperations } from './relay-app-operations.js'

const AdminAssignmentMoveSchema = z
  .object({
    v: z.literal(1),
    userId: z.string().min(1).max(256),
    relayHostId: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
    targetCellId: z.string().min(1).max(128)
  })
  .strict()

const AdminMigrationCompleteSchema = z
  .object({
    v: z.literal(1),
    userId: z.string().min(1).max(256),
    relayHostId: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
    assignmentEpoch: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
  })
  .strict()

const AdminRegisteredCellMigrationSupersedeSchema = z
  .object({
    v: z.literal(1),
    sourceCellId: z.string().min(1).max(128),
    currentTargetCellId: z.string().min(1).max(128),
    replacementTargetCellId: z.string().min(1).max(128),
    limit: z.number().int().min(1).max(100),
    confirmation: z.literal('SUPERSEDE_REGISTERED_CELL_MIGRATIONS')
  })
  .strict()
  .refine(
    (value) =>
      new Set([value.sourceCellId, value.currentTargetCellId, value.replacementTargetCellId])
        .size === 3
  )

export function registerAssignmentMigrationRoutes(
  postDirectorAdmin: PostDirectorAdmin,
  operations: Pick<RelayAppOperations, 'assignments'>
): void {
  postDirectorAdmin('/v1/admin/evacuate', AdminAssignmentMoveSchema, async (body) => {
    const migration = await operations.assignments.startEvacuation(
      { userId: body.userId, relayHostId: body.relayHostId },
      body.targetCellId
    )
    return { v: 1, migration }
  })
  postDirectorAdmin('/v1/admin/migration-complete', AdminMigrationCompleteSchema, async (body) => {
    await operations.assignments.completeEvacuation(
      { userId: body.userId, relayHostId: body.relayHostId },
      body.assignmentEpoch
    )
    return { ok: true }
  })
  postDirectorAdmin(
    '/v1/admin/migration-supersede-cell',
    AdminRegisteredCellMigrationSupersedeSchema,
    async (body) => {
      const superseded = await operations.assignments.supersedeRegisteredCellEvacuations(
        body.sourceCellId,
        body.currentTargetCellId,
        body.replacementTargetCellId,
        body.limit
      )
      return { v: 1, superseded }
    }
  )
  postDirectorAdmin('/v1/admin/rebalance-dormant', AdminAssignmentMoveSchema, async (body) => {
    const assignment = await operations.assignments.rebalanceDormant(
      { userId: body.userId, relayHostId: body.relayHostId },
      body.targetCellId
    )
    return { v: 1, assignment }
  })
}
