import {
  RELAY_MAX_CELL_CONNECTION_UNOBSERVED_BOUND,
  relayCellAdmissionBounds
} from '@orca-cloud/relay-contract/admission-budgets'
import { z } from 'zod'
import { RELAY_MAX_CELL_CAPACITY_REQUESTS } from '../config.js'
import {
  RelayCellConnectionHardCapSchema,
  CellIdSchema,
  CellAdmissionStateSchema,
  isCanonicalRelayOrigin
} from './cell-request-schemas.js'
import type { PostDirectorAdmin } from './director-admin-post.js'
import type { RelayAppOperations } from './relay-app-operations.js'

const CellConfigShape = {
  v: z.literal(1),
  cellId: CellIdSchema,
  cellUrl: z.string().url().max(2_048).refine(isCanonicalRelayOrigin),
  capacityRequests: z.number().int().positive().max(RELAY_MAX_CELL_CAPACITY_REQUESTS),
  connectionHardCap: RelayCellConnectionHardCapSchema.optional(),
  connectionUnobservedBound: z
    .number()
    .int()
    .nonnegative()
    .max(RELAY_MAX_CELL_CONNECTION_UNOBSERVED_BOUND)
    .optional()
} as const

const AdminCellConfigSchema = z
  .union([
    z
      .object({
        ...CellConfigShape,
        enabled: z.boolean()
      })
      .strict(),
    z
      .object({
        ...CellConfigShape,
        state: CellAdmissionStateSchema
      })
      .strict()
  ])
  .refine(
    (value) =>
      (value.connectionHardCap === undefined) === (value.connectionUnobservedBound === undefined),
    { message: 'connection hard cap and unobserved bound must be configured together' }
  )
  .refine(
    (value) =>
      value.connectionHardCap === undefined ||
      value.connectionUnobservedBound! <=
        relayCellAdmissionBounds(value.connectionHardCap).maxUnobservedBound,
    { message: 'connection unobserved bound must leave ordinary admission capacity' }
  )

export function registerCellConfigRoute(
  postDirectorAdmin: PostDirectorAdmin,
  operations: Pick<RelayAppOperations, 'assignments'>
): void {
  postDirectorAdmin('/v1/admin/cell-config', AdminCellConfigSchema, async (body) => {
    await operations.assignments.configureCell(
      {
        id: body.cellId,
        url: body.cellUrl,
        capacityRequests: body.capacityRequests,
        connectionHardCap: body.connectionHardCap,
        connectionUnobservedBound: body.connectionUnobservedBound
      },
      'state' in body ? body.state : body.enabled
    )
    return { ok: true }
  })
}
