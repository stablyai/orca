import { Hono } from 'hono'
import {
  createAdminIdentityVerifier,
  createRegionalRehomeRuntimeTokenVerifier,
  createRegionalRehomeTokenVerifier,
  createRuntimeTokenVerifier
} from './authentication/admin-token-verifier.js'
import { registerCellSeatFeedRoute } from './cell/seats/cell-seat-feed-route.js'
import { registerCellReserveRoutes } from './cell/reservations/cell-reserve-routes.js'
import type { RelayConfig } from './config.js'
import { googleMetadataIdentityToken } from './authentication/google-metadata-identity-token.js'
import { createRelayTokenVerifier } from './authentication/relay-token-verifier.js'
import { createAdminOperationRejector } from './routes/admin-operation-rejection.js'
import { registerAssignRoute } from './routes/assign-route.js'
import { registerAssignmentMigrationRoutes } from './routes/assignment-migration-routes.js'
import { registerCellAdmissionRoutes } from './routes/cell-admission-routes.js'
import { registerCellConfigRoute } from './routes/cell-config-route.js'
import { registerCellDrainRoutes } from './routes/cell-drain-routes.js'
import { registerCellEvacuationRoutes } from './routes/cell-evacuation-routes.js'
import { registerCellFenceRoutes } from './routes/cell-fence-routes.js'
import { registerCellHeartbeatRoutes } from './routes/cell-heartbeat-routes.js'
import { registerCellInspectionRoutes } from './routes/cell-inspection-routes.js'
import { createDirectorAdminPost } from './routes/director-admin-post.js'
import { registerDrainAttemptRoutes } from './routes/drain-attempt-routes.js'
import { createPublicAssignmentLane } from './routes/public-assignment-lane.js'
import { registerReadinessRoutes } from './routes/readiness-routes.js'
import { registerRegionCatalogRoute } from './routes/region-catalog-route.js'
import { registerRegionalRehomeRoutes } from './routes/regional-rehome-routes.js'
import type { RelayAppEnv, RelayAppOperations } from './routes/relay-app-operations.js'
import { registerRequestMiddleware } from './routes/request-middleware.js'
import { registerResolveRoute } from './routes/resolve-route.js'
import { registerRuntimeStatusRoute } from './routes/runtime-status-route.js'

export function createRelayApp(
  config: RelayConfig,
  operations: RelayAppOperations
): Hono<RelayAppEnv> {
  const app = new Hono<RelayAppEnv>()
  // Shared with the host-control upgrade and local readiness: one cached key set per process.
  const verifyRelayToken = createRelayTokenVerifier(config, operations.relayJwks)
  const verifyAdminIdentity = createAdminIdentityVerifier(config)
  const verifyRuntimeToken = createRuntimeTokenVerifier(config)
  const verifyRegionalRehomeToken = createRegionalRehomeTokenVerifier(config)
  const verifyRegionalRehomeRuntimeToken = createRegionalRehomeRuntimeTokenVerifier(config)
  const regionalRehomeFetch = operations.regionalRehomeFetch ?? fetch
  const regionalRehomeIdentityToken =
    operations.regionalRehomeIdentityToken ??
    ((audience: string) => googleMetadataIdentityToken(audience, regionalRehomeFetch))
  const rejectAdminOperation = createAdminOperationRejector(config)
  const postDirectorAdmin = createDirectorAdminPost(app, config, rejectAdminOperation)
  const publicAssignmentLane = createPublicAssignmentLane(config, operations)

  // Hono runs handlers in registration order; middleware stays ahead of every route.
  registerRequestMiddleware(app, verifyAdminIdentity)
  registerCellSeatFeedRoute(app, config, {
    verifyRegionalRehomeToken,
    cellIncarnation: operations.cellIncarnation,
    seatFeed: operations.cellSeatFeed,
    isDraining: operations.isDraining,
    runtimeCounts: operations.runtimeCounts,
    cellFlags: operations.cellFlags,
    onReserverPoll: operations.cellReserverPoll,
    admitModeEffective: operations.cellAdmitModeEffective,
    admitModeRaw: operations.cellAdmitModeRaw,
    reserveCounts: operations.cellReserveCounts,
    placementCeiling: operations.cellPlacementCeiling
  })
  registerCellReserveRoutes(app, config, {
    verifyRegionalRehomeToken,
    reserve: operations.cellReserve,
    demote: operations.cellDemote
  })
  registerReadinessRoutes(app, config, operations)
  registerRegionCatalogRoute(app, config, operations)
  registerAssignRoute(app, config, operations, verifyRelayToken, publicAssignmentLane)
  registerResolveRoute(app, config, operations, publicAssignmentLane)
  registerCellDrainRoutes(app, config, operations, {
    verifyRegionalRehomeToken,
    verifyRegionalRehomeRuntimeToken,
    regionalRehomeIdentityToken,
    rejectAdminOperation
  })
  registerRuntimeStatusRoute(app, config, operations)
  registerCellHeartbeatRoutes(app, config, operations, { verifyRuntimeToken, rejectAdminOperation })
  registerRegionalRehomeRoutes(app, config, operations, {
    regionalRehomeIdentityToken,
    regionalRehomeFetch,
    rejectAdminOperation
  })
  registerAssignmentMigrationRoutes(postDirectorAdmin, operations)
  registerCellAdmissionRoutes(postDirectorAdmin, operations)
  registerCellFenceRoutes(postDirectorAdmin, operations)
  registerDrainAttemptRoutes(postDirectorAdmin, operations)
  registerCellConfigRoute(postDirectorAdmin, operations)
  registerCellEvacuationRoutes(app, config, postDirectorAdmin, operations)
  registerCellInspectionRoutes(app, config, operations, rejectAdminOperation)
  return app
}
