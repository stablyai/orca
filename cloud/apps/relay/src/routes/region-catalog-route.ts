import type { Hono } from 'hono'
import type { RelayAssignmentStore } from '../assignment/assignment-store.js'
import type { RelayConfig } from '../config.js'
import { isRelayDatabaseTransientError } from '../database/relay-database-transient-error.js'
import type { RelayAppEnv, RelayAppOperations } from './relay-app-operations.js'

const REGION_CATALOG_CACHE_MS = 30_000

export function registerRegionCatalogRoute(
  app: Hono<RelayAppEnv>,
  config: RelayConfig,
  operations: Pick<RelayAppOperations, 'assignments'>
): void {
  let regionCatalogCache:
    | { expiresAt: number; value: Awaited<ReturnType<RelayAssignmentStore['regionCatalog']>> }
    | undefined
  let regionCatalogRefresh:
    | Promise<Awaited<ReturnType<RelayAssignmentStore['regionCatalog']>>>
    | undefined
  const regionCatalog = async () => {
    const now = Date.now()
    if (regionCatalogCache && regionCatalogCache.expiresAt > now) {
      return regionCatalogCache.value
    }
    regionCatalogRefresh ??= operations.assignments.regionCatalog().then((value) => {
      regionCatalogCache = { expiresAt: Date.now() + REGION_CATALOG_CACHE_MS, value }
      return value
    })
    try {
      return await regionCatalogRefresh
    } finally {
      regionCatalogRefresh = undefined
    }
  }
  app.get('/v1/regions', async (context) => {
    if (config.role === 'cell') {
      return context.json({ error: 'director_only' }, 404)
    }
    try {
      return context.json({ v: 1, regions: await regionCatalog() })
    } catch (error) {
      if (!isRelayDatabaseTransientError(error)) {
        throw error
      }
      // Same contract as the assignment routes: a database that is briefly out
      // of reach is a retry, not a director fault.
      context.header('Retry-After', String(config.publicAssignmentRetryAfterSeconds))
      return context.json({ error: 'region_catalog_temporarily_unavailable' }, 503)
    }
  })
}
