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
import type { PostDirectorAdmin } from './director-admin-post.js'
import type { RelayAppOperations } from './relay-app-operations.js'

export function registerCellFenceRoutes(
  postDirectorAdmin: PostDirectorAdmin,
  operations: Pick<RelayAppOperations, 'assignments'>
): void {
  postDirectorAdmin(
    '/v1/admin/cell-fence-adopt-legacy',
    AdminCellFenceLegacyAdoptionSchema,
    async (body) => {
      const expiresAt = await operations.assignments.adoptLegacyCellFence(
        body.cellId,
        body.cellIncarnation
      )
      return { v: 1, cellId: body.cellId, expiresAt }
    }
  )
  postDirectorAdmin(
    '/v1/admin/cell-fence-commit-legacy-adoption',
    AdminCellFenceLegacyAdoptionCommitSchema,
    async (body) => {
      await operations.assignments.commitLegacyCellFenceAdoption(body.cellId, body.cellIncarnation)
      return { v: 1, cellId: body.cellId, committed: true }
    }
  )
  postDirectorAdmin('/v1/admin/cell-fence-attest', AdminCellFenceAttestSchema, async (body) => {
    const evidence = cellFenceAttemptEvidence(body)
    const result = await operations.assignments.attestCellFenceAttempt(evidence, body.gceOperation)
    return {
      v: 1,
      cellId: body.cellId,
      expiresAt: result.expiresAt,
      attempt: result.attempt
    }
  })
  postDirectorAdmin(
    '/v1/admin/cell-fence-attempt-prepare',
    AdminCellFenceAttemptPrepareSchema,
    async (body) => {
      const evidence = cellFenceAttemptEvidence(body)
      const attempt = await operations.assignments.prepareCellFenceAttempt(evidence)
      return { v: 1, attempt }
    }
  )
  postDirectorAdmin(
    '/v1/admin/cell-fence-attempt-start',
    AdminCellFenceAttemptUpdateSchema,
    async (body) => {
      const evidence = cellFenceAttemptEvidence(body)
      const result = await operations.assignments.startCellFenceApply(
        evidence,
        body.invocationId,
        body.invocationRequestReason
      )
      return { v: 1, ...result }
    }
  )
  postDirectorAdmin('/v1/admin/cell-fence-attempt-plan', AdminCellFencePlanSchema, async (body) => {
    const evidence = cellFenceAttemptEvidence(body)
    const attempt = await operations.assignments.bindCellFencePlanGeneration(
      evidence,
      body.planObjectGeneration
    )
    return { v: 1, attempt }
  })
  postDirectorAdmin(
    '/v1/admin/cell-fence-attempt-operation',
    AdminCellFenceOperationSchema,
    async (body) => {
      const evidence = cellFenceAttemptEvidence(body)
      const result = await operations.assignments.recordCellFenceOperation(
        evidence,
        body.invocationId,
        body.invocationRequestReason,
        body.gceOperation
      )
      return { v: 1, ...result }
    }
  )
  postDirectorAdmin(
    '/v1/admin/cell-fence-attempt-status',
    AdminCellFenceAttemptStatusSchema,
    async (body) => {
      const attempt = await operations.assignments.cellFenceAttempt(body.cellId)
      return { v: 1, attempt }
    }
  )
  postDirectorAdmin(
    '/v1/admin/cell-fence-attempt-abort',
    AdminCellFenceAttemptAbortSchema,
    async (body) => {
      const evidence = cellFenceAttemptEvidence(body)
      const attempt = await operations.assignments.abortCellFenceAttempt(evidence)
      return { v: 1, attempt }
    }
  )
}
