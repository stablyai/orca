import {
  type CellInventoryHoldCounts,
  emptyCellInventoryHoldCounts
} from './cell-inventory-hold-samples.js'
import type { RelayDatabase } from './database.js'
import { PostgresDatabase } from './postgres-database.js'
import {
  emptyPostgresPoolPressureCounts,
  type PostgresPoolPressureCounts
} from './postgres-pool-pressure.js'

export function consumeRelayDatabasePoolPressure(
  database: RelayDatabase
): PostgresPoolPressureCounts {
  return database instanceof PostgresDatabase
    ? database.consumePoolPressure()
    : emptyPostgresPoolPressureCounts()
}

export function consumeRelayCellInventoryHold(database: RelayDatabase): CellInventoryHoldCounts {
  const holder = database as { consumeHoldCounts?: () => CellInventoryHoldCounts }
  return holder.consumeHoldCounts?.() ?? emptyCellInventoryHoldCounts()
}

export function readRelayDatabasePoolPressure(database: RelayDatabase): PostgresPoolPressureCounts {
  return database instanceof PostgresDatabase
    ? database.peekPoolPressure()
    : emptyPostgresPoolPressureCounts()
}

// How long the longest-waiting pooled query has queued so far; 0 when none waits.
export function readRelayDatabasePoolOldestWaitMs(database: RelayDatabase): number {
  return database instanceof PostgresDatabase ? database.poolOldestWaitMs() : 0
}
