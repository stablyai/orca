import { z } from 'zod'
import type { PostDirectorAdmin } from './director-admin-post.js'
import type { RelayAppOperations } from './relay-app-operations.js'

const AdminDrainAttemptPrepareSchema = z
  .object({
    v: z.literal(1),
    attemptId: z.string().uuid(),
    cellId: z.string().min(1).max(128),
    cellIncarnation: z.string().uuid(),
    traceValue: z.string().uuid(),
    graceMs: z.literal(120_000),
    confirmation: z.literal('PREPARE_LEGACY_DRAIN')
  })
  .strict()

const AdminDrainAttemptMutationSchema = z
  .object({
    v: z.literal(1),
    attemptId: z.string().uuid(),
    cellId: z.string().min(1).max(128),
    cellIncarnation: z.string().uuid()
  })
  .strict()

const AdminDrainAttemptReceiptSchema = AdminDrainAttemptMutationSchema.extend({
  traceValue: z.string().uuid(),
  backendStatus: z.number().int().min(200).max(299),
  backendInstance: z.string().min(1).max(256).optional()
}).strict()

const AdminDrainAttemptRecoverSchema = z
  .object({
    v: z.literal(1),
    cellId: z.string().min(1).max(128),
    cellIncarnation: z.string().uuid(),
    confirmation: z.literal('RECOVER_LEGACY_DRAIN')
  })
  .strict()

export function registerDrainAttemptRoutes(
  postDirectorAdmin: PostDirectorAdmin,
  operations: Pick<RelayAppOperations, 'assignments'>
): void {
  postDirectorAdmin(
    '/v1/admin/drain-attempt-prepare',
    AdminDrainAttemptPrepareSchema,
    async (body) => {
      const result = await operations.assignments.prepareCellDrainAttempt({
        attemptId: body.attemptId,
        cellId: body.cellId,
        cellIncarnation: body.cellIncarnation,
        traceValue: body.traceValue,
        plannedGraceMs: body.graceMs
      })
      return { v: 1, ...result }
    }
  )
  postDirectorAdmin(
    '/v1/admin/drain-attempt-send',
    AdminDrainAttemptMutationSchema,
    async (body) => {
      const attempt = await operations.assignments.beginCellDrainSend(body)
      return { v: 1, attempt }
    }
  )
  postDirectorAdmin(
    '/v1/admin/drain-attempt-receipt',
    AdminDrainAttemptReceiptSchema,
    async (body) => {
      const attempt = await operations.assignments.recordCellDrainApplicationReceipt(body)
      return { v: 1, attempt }
    }
  )
  postDirectorAdmin(
    '/v1/admin/drain-attempt-recover-forward',
    AdminDrainAttemptRecoverSchema,
    async (body) => {
      const result = await operations.assignments.prepareCellDrainRecovery(body)
      return { v: 1, ...result }
    }
  )
}
