import {
  RELAY_MAX_CELL_CONNECTION_UNOBSERVED_BOUND,
  relayCellAdmissionBounds
} from '@orca-cloud/relay-contract/admission-budgets'
import type { Hono } from 'hono'
import { z } from 'zod'
import { RELAY_MAX_CELL_CAPACITY_REQUESTS, type RelayConfig } from '../config.js'
import { type RejectAdminOperation, requestTooLarge } from './admin-operation-rejection.js'
import {
  RelayCellConnectionHardCapSchema,
  CellIdSchema,
  CellAdmissionStateSchema,
  isCanonicalRelayOrigin
} from './cell-request-schemas.js'
import type { RelayAppEnv, RelayAppOperations } from './relay-app-operations.js'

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
      (value.connectionHardCap === undefined) ===
      (value.connectionUnobservedBound === undefined),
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
  app: Hono<RelayAppEnv>,
  config: RelayConfig,
  operations: Pick<RelayAppOperations, 'assignments'>,
  rejectAdminOperation: RejectAdminOperation
): void {
  app.post('/v1/admin/cell-config', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminCellConfigSchema.safeParse(await context.req.json().catch(() => null))
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      await operations.assignments.configureCell(
        {
          id: body.data.cellId,
          url: body.data.cellUrl,
          capacityRequests: body.data.capacityRequests,
          connectionHardCap: body.data.connectionHardCap,
          connectionUnobservedBound: body.data.connectionUnobservedBound
        },
        'state' in body.data ? body.data.state : body.data.enabled
      )
      return context.json({ ok: true })
    } catch (error) {
      return rejectAdminOperation(context, error, 409)
    }
  })
}
