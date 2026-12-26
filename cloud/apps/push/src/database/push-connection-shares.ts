import type { CloudDatabase as PushDatabase } from '@orca-cloud/cloud-database/cloud-database'
import { limitPushDatabaseConcurrency } from './push-background-database.js'
import { openPushRequestDatabases, type PushRequestDatabases } from './push-request-database.js'

const RESERVED_SHARE = 0.4
const MAX_HOUSEKEEPING_CONNECTIONS = 3

export type PushConnectionLimits = { requests: number; background: number; housekeeping: number }

// At a pool of 10: 6 requests plus 3 claims or prunes always leave a completion one connection.
export function pushConnectionLimits(poolMax: number): PushConnectionLimits {
  const reserved = Math.max(1, Math.floor(poolMax * RESERVED_SHARE))
  const side = Math.max(1, poolMax - reserved)
  return {
    requests: side,
    background: side,
    housekeeping: Math.min(MAX_HOUSEKEEPING_CONNECTIONS, Math.max(1, side - 1))
  }
}

export type PushConnectionShares = {
  requests: PushRequestDatabases
  // Device lookup, renewal and completion of a delivery already claimed.
  completions: PushDatabase
  // Claims and prune: work that can wait, so it never holds every background connection.
  housekeeping: PushDatabase
}

export function sharePushConnections(
  database: PushDatabase,
  poolMax: number
): PushConnectionShares {
  const limits = pushConnectionLimits(poolMax)
  const completions = limitPushDatabaseConcurrency(database, limits.background)
  return {
    requests: openPushRequestDatabases(database, limits.requests),
    completions,
    housekeeping: limitPushDatabaseConcurrency(completions, limits.housekeeping)
  }
}
