import type { Hono } from 'hono'
import { z } from 'zod'
import type { RelayConfig } from '../config.js'
import { isRelayDatabaseTransientError } from '../database/relay-database-transient-error.js'
import { classifyShadowSeat } from '../cell/seats/shadow-directory-compare.js'
import { type RejectAdminOperation, requestTooLarge } from './admin-operation-rejection.js'
import type { RelayAppEnv, RelayAppOperations } from './relay-app-operations.js'

const AdminHostWhereaboutsSchema = z
  .object({
    v: z.literal(1),
    relayHostId: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
    userId: z.string().min(1).max(256).optional()
  })
  .strict()

const AdminCellStatusSchema = z
  .object({
    v: z.literal(1),
    cellId: z.string().min(1).max(128),
    // Opt-in: a director without it answers 400, which tells a script to keep today's refusal.
    view: z.literal('reserve-aware').optional()
  })
  .strict()

export function registerCellInspectionRoutes(
  app: Hono<RelayAppEnv>,
  config: RelayConfig,
  operations: Pick<
    RelayAppOperations,
    'assignments' | 'cellIncarnation' | 'reservePlacement' | 'shadowSeats'
  >,
  rejectAdminOperation: RejectAdminOperation
): void {
  // Per director instance: tooling may ask more than one to see every map.
  app.post('/v1/admin/host-whereabouts', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminHostWhereaboutsSchema.safeParse(await context.req.json().catch(() => null))
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    const { relayHostId } = body.data
    const shadow = operations.shadowSeats
    const now = Date.now()
    // Without a user id only the map can name one: relay_assignments has no host-id index.
    const userIds = body.data.userId ? [body.data.userId] : (shadow?.userIdsOf(relayHostId) ?? [])
    try {
      const cellIds = new Set<string>()
      const users = []
      for (const userId of userIds) {
        const identity = { userId, relayHostId }
        const database = await operations.assignments.hostWhereabouts(identity)
        const seats = shadow?.seatsOf(userId, relayHostId) ?? []
        const recentlyLeft = shadow?.recentlyLeftOf(userId, relayHostId, now) ?? []
        if (database) {
          cellIds.add(database.cellId)
        }
        if (database?.openMigration) {
          cellIds.add(database.openMigration.sourceCellId)
          cellIds.add(database.openMigration.targetCellId)
        }
        for (const entry of [...seats, ...recentlyLeft]) {
          cellIds.add(entry.cellId)
        }
        users.push({
          userId,
          database,
          seats,
          recentlyLeft,
          // As /v1/resolve sees it: a row on a cell that is not live reads as no answer.
          verdict: shadow
            ? classifyShadowSeat(
                shadow,
                identity,
                database && shadow.cellLiveness(database.cellId, now) !== 'unlive'
                  ? database
                  : null,
                now
              )
            : null
        })
      }
      const cells = Object.fromEntries(
        [...cellIds].sort().map((cellId) => {
          const state = shadow?.cellState(cellId)
          return [
            cellId,
            state
              ? {
                  status: state.status,
                  pollAgeMs: state.lastLiveAt === undefined ? null : now - state.lastLiveAt,
                  lastFailure: state.lastFailure ?? null,
                  draining: state.draining ?? null,
                  flagsApplied: state.flagsApplied ?? null
                }
              : null
          ]
        })
      )
      return context.json({
        v: 1,
        directorIncarnation: operations.cellIncarnation ?? null,
        relayHostId,
        shadow: shadow ? { state: 'on', complete: shadow.isComplete() } : { state: 'off' },
        users,
        cells
      })
    } catch (error) {
      if (!isRelayDatabaseTransientError(error)) {
        throw error
      }
      return context.json({ error: 'database_temporarily_unavailable' }, 503)
    }
  })
  app.post('/v1/admin/cell-status', async (context) => {
    if (config.role !== 'director') {
      return context.json({ error: 'director_only' }, 404)
    }
    if (!context.get('adminIdentity')) {
      return context.json({ error: 'invalid_token' }, 401)
    }
    if (requestTooLarge(context.req.header('content-length'))) {
      return context.json({ error: 'request_too_large' }, 413)
    }
    const body = AdminCellStatusSchema.safeParse(await context.req.json().catch(() => null))
    if (!body.success) {
      return context.json({ error: 'invalid_request' }, 400)
    }
    try {
      // Without the opt-in a reserve-mode cell stays a 404, so an older script never reads its
      // mirror rows as host counts.
      if (body.data.view !== 'reserve-aware') {
        const status = await operations.assignments.cellDeploymentStatus(body.data.cellId)
        return context.json({ v: 1, status })
      }
      const result = await operations.assignments.reserveAwareCellDeploymentStatus(body.data.cellId)
      if (result.admitMode === 'db') {
        return context.json({ v: 1, status: { ...result.status, reserve: null } })
      }
      const view = operations.reservePlacement?.cellStatus(
        body.data.cellId,
        result.status.runtime?.cellIncarnation
      ) ?? { ok: false, reason: 'placement-off' }
      if (!view.ok) {
        context.header('Retry-After', String(config.publicAssignmentRetryAfterSeconds))
        return context.json({ error: 'reserve_status_unavailable', reason: view.reason }, 503)
      }
      return context.json({
        v: 1,
        status: { ...result.status, perHost: null, reserve: view.reserve }
      })
    } catch (error) {
      return rejectAdminOperation(context, error, 404)
    }
  })
}
