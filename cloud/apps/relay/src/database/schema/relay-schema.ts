import { POSTGRES_STATEMENT_STATS_MIGRATION } from '../postgres-statement-stats.js'
import { ACTIVITY_TABLES } from './activity-tables.js'
import { ASSIGNMENT_TABLES, REGIONAL_REHOME_DEFAULT_HOST_COOLDOWN_MS } from './assignment-tables.js'
import { CELL_OPERATION_TABLES } from './cell-operation-tables.js'
import { CELL_TABLES } from './cell-tables.js'
import { CREDENTIAL_TABLES } from './credential-tables.js'
import { REGION_LIST } from './region-check-list.js'

// RULE - no new index and no new column on `relay_control_connection_reservations`,
// `relay_confirm_results`, `relay_audit_events`, `relay_connection_bases`, or any other large
// table may be added to SCHEMA or to POSTGRES_SCHEMA_MIGRATIONS. The catalog pre-check skips a
// lock-taking statement only once the object exists, so a brand-new one reports missing on every
// director at once and each runs a non-concurrent build over the whole table. POSTGRES_LOCK_TIMEOUT_MS
// bounds how long that build waits for its lock, not how long it holds it. Build the index out of
// band with CREATE INDEX CONCURRENTLY first, then add it here, where the pre-check skips it forever
// after.
// Constraint swaps are matched by NAME in pg_constraint, never by body, because the CHECK list is
// generated from REGION_LIST. Changing a constraint's definition under the same name therefore does
// nothing on boot: an operator drops it, and the next boot adds the current definition back.
// relay_confirmable_splices, relay_cell_drain_attempts and relay_migration_leases are no longer
// created; nothing ever wrote them. Databases that have them keep them empty until a drop is safe:
// an older image still creates them at boot, and a drop racing that CREATE can fail its schema step.
// Account erasure in orca-cloud must be deployed with retired-table support (orca-cloud#493) first.
export const SCHEMA = [
  CREDENTIAL_TABLES,
  ASSIGNMENT_TABLES,
  CELL_TABLES,
  CELL_OPERATION_TABLES,
  ACTIVITY_TABLES
].join('')

// Replace auto-named legacy single-region checks with named bidirectional checks; current-schema databases no-op without either statement dropping the other.
export const POSTGRES_SCHEMA_MIGRATIONS = [
  POSTGRES_STATEMENT_STATS_MIGRATION,
  `ALTER TABLE relay_region_decisions ADD COLUMN IF NOT EXISTS last_considered_at BIGINT NOT NULL DEFAULT 0`,
  `ALTER TABLE relay_region_decisions ADD COLUMN IF NOT EXISTS cohort_bucket BIGINT NOT NULL DEFAULT 0`,
  `ALTER TABLE relay_region_rehome_attempts
     DROP CONSTRAINT IF EXISTS relay_region_rehome_attempts_preferred_region_check`,
  `ALTER TABLE relay_region_rehome_attempts
     ADD CONSTRAINT relay_region_rehome_attempts_preferred_region_valid
     CHECK (preferred_region IN (${REGION_LIST}))`,
  `ALTER TABLE relay_region_rehome_control
     ADD COLUMN IF NOT EXISTS host_cooldown_ms BIGINT NOT NULL
     DEFAULT ${REGIONAL_REHOME_DEFAULT_HOST_COOLDOWN_MS}`,
  `ALTER TABLE relay_control_capabilities ADD COLUMN IF NOT EXISTS idle_regional_rehome BIGINT NOT NULL DEFAULT 0`,
  `ALTER TABLE relay_region_rehome_attempts ADD COLUMN IF NOT EXISTS source_generation BIGINT NOT NULL DEFAULT 0`,
  // Nullable with no default, so the rewrite is catalog-only; every row
  // aborted before this column existed reads as an unattributed abort.
  `ALTER TABLE relay_region_rehome_attempts ADD COLUMN IF NOT EXISTS abort_reason TEXT`,
  // Only same-cap roll stamps migration-only; other parked hosts stay pinned. Nullable/no-default is catalog-only, and pre-column isolates retain unmarked legacy behavior.
  `ALTER TABLE relay_cell_admission ADD COLUMN IF NOT EXISTS roll_isolated_at BIGINT`,
  // The cap the cell last reported enforcing; see cell-connection-cap.ts. Nullable with no default,
  // so the rewrite is catalog-only, and a director that predates it neither reads nor clears it.
  `ALTER TABLE relay_cell_connection_limits ADD COLUMN IF NOT EXISTS reported_hard_cap BIGINT`,
  // Deferrable DROP: one boot must win ACCESS EXCLUSIVE against continuous writes; restarting 28 directors would repeat the lock queue. Once absent, catalog precheck skips it.
  `-- schema-deferrable: one boot has to win ACCESS EXCLUSIVE on a table written ~475/s
   DROP INDEX IF EXISTS relay_assignment_activity_expiry`,
  // Dropping expiry index permits HOT; fillfactor 70 leaves room for versions (100% HOT vs 0.5% at 100). Catalog-only SHARE UPDATE EXCLUSIVE blocks vacuum/DDL, not reads/writes; defer with the drop and let pages converge through renewals.
  `-- schema-deferrable: buys nothing until the drop above lands
   ALTER TABLE relay_assignment_activity_leases SET (fillfactor = 70)`,
  // Slow ~5.5GB-index autovacuums from ~3 to ~15min at 20ms/200 cost units to reduce shared-DB cache eviction. Deferrable: vacuum holds the same lock, and boot needs no change.
  `-- schema-deferrable: a running vacuum holds the lock this needs
   ALTER TABLE relay_control_connection_reservations SET (autovacuum_vacuum_cost_delay = 20)`,
  `-- schema-deferrable: a running vacuum holds the lock this needs
   ALTER TABLE relay_control_connection_reservations SET (autovacuum_vacuum_cost_limit = 200)`
]

// The exact statement list a Postgres boot applies, in order, so the lock-target census can read
// what production runs rather than a copy of it. The SQLite path keeps SCHEMA on its own.
export function relayPostgresSchemaStatements(): string[] {
  return [...SCHEMA.split(';'), ...POSTGRES_SCHEMA_MIGRATIONS]
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)
}
