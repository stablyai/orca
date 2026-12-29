import type Database from '../../../../sqlite/sync-database'
import type { SqliteRow } from '../../../../sqlite/sqlite-statement'
import {
  CACHE_REVISIONS_TABLE_SQL,
  CACHE_REVISION_TRIGGER_PREFIX,
  EXPECTED_CACHE_REVISION_TRIGGERS,
  RECREATE_CACHE_REVISION_TRIGGERS_SQL,
  TEMP_OWN_REVISIONS_SQL,
  normalizeTriggerSql,
  type OrchestrationCacheRevisionScope
} from './orchestration-cache-revision-schema'
import { isNonNegativeSafeInteger } from '#shared/validation/non-negative-safe-integer'

export type { OrchestrationCacheRevisionScope }

type ConnectionState = {
  tempInstalled: boolean
  verifiedSchemaVersion: number | null
  triggersIntact: boolean
  lastExternalRev: Record<OrchestrationCacheRevisionScope, number>
  behindEpoch: Record<OrchestrationCacheRevisionScope, number>
}

const connectionStates = new WeakMap<Database.Database, ConnectionState>()

function stateFor(db: Database.Database): ConnectionState {
  let state = connectionStates.get(db)
  if (!state) {
    state = {
      tempInstalled: false,
      verifiedSchemaVersion: null,
      triggersIntact: false,
      lastExternalRev: {
        projection_facts: -Infinity,
        agent_sender_history: -Infinity,
        agent_sender_principals: -Infinity,
        linked_worker_states: -Infinity
      },
      behindEpoch: {
        projection_facts: 0,
        agent_sender_history: 0,
        agent_sender_principals: 0,
        linked_worker_states: 0
      }
    }
    connectionStates.set(db, state)
  }
  return state
}

function hasRevisionSeedRow(db: Database.Database): boolean {
  try {
    return Boolean(
      db.prepare('SELECT 1 FROM main.orchestration_cache_revisions WHERE id = 1').get()
    )
  } catch {
    return false
  }
}

function verifyTriggersIntact(db: Database.Database): boolean {
  const rows = db
    .prepare(
      `SELECT name, sql FROM main.sqlite_master
       WHERE type = 'trigger' AND name LIKE '${CACHE_REVISION_TRIGGER_PREFIX.replaceAll('_', '!_')}%' ESCAPE '!'`
    )
    .all()
  if (rows.length < EXPECTED_CACHE_REVISION_TRIGGERS.size) {
    return false
  }
  let matched = 0
  for (const row of rows) {
    const name = typeof row.name === 'string' ? row.name : ''
    const expectedSql = EXPECTED_CACHE_REVISION_TRIGGERS.get(name)
    if (!expectedSql) {
      continue
    }
    const actualSql = typeof row.sql === 'string' ? normalizeTriggerSql(row.sql) : ''
    if (actualSql !== expectedSql) {
      return false
    }
    matched += 1
  }
  return matched === EXPECTED_CACHE_REVISION_TRIGGERS.size
}

/** Installs or updates the persistent single-row revision table and write triggers (O(1), no index builds). */
export function installOrchestrationCacheRevisions(db: Database.Database): void {
  if (!hasRevisionSeedRow(db) || !verifyTriggersIntact(db)) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(CACHE_REVISIONS_TABLE_SQL)
      db.exec(RECREATE_CACHE_REVISION_TRIGGERS_SQL)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  // Prime trigger verification before the first presentation read inside a savepoint.
  readOrchestrationCacheExternalVersion(db, 'projection_facts')
}

function ensureOwnRevisionTracker(db: Database.Database): boolean {
  const state = stateFor(db)
  if (state.tempInstalled) {
    return true
  }
  try {
    db.exec(TEMP_OWN_REVISIONS_SQL)
    if (!db.isTransaction) {
      state.tempInstalled = true
    }
    return true
  } catch {
    return false
  }
}

function triggersAreIntact(db: Database.Database, state: ConnectionState, sv: number): boolean {
  if (state.verifiedSchemaVersion === sv) {
    return state.triggersIntact
  }
  const intact = verifyTriggersIntact(db)
  if (!db.isTransaction) {
    state.triggersIntact = intact
    state.verifiedSchemaVersion = sv
  }
  return intact
}

function fallbackKey(db: Database.Database): string {
  const row = db
    .prepare(
      `SELECT
        (SELECT 1 FROM main.dispatch_contexts LIMIT 1) AS source,
        (SELECT data_version FROM pragma_data_version) AS dv,
        (SELECT schema_version FROM pragma_schema_version) AS sv`
    )
    .get()
  const dv = typeof row?.dv === 'number' ? row.dv : 0
  const sv = typeof row?.sv === 'number' ? row.sv : 0
  return `fallback:${dv}:${sv}`
}

function formatScopeVersion(
  state: ConnectionState,
  scope: OrchestrationCacheRevisionScope,
  rev: number,
  own: number,
  sv: number
): string {
  const ext = rev - own
  if (ext < state.lastExternalRev[scope]) {
    // External revision moved backwards (e.g. crash/downgrade/restore): bump this scope's epoch.
    state.behindEpoch[scope] += 1
  }
  state.lastExternalRev[scope] = ext
  return `rev:${ext}:${sv}:${state.behindEpoch[scope]}`
}

function scopeReadSql(scope: OrchestrationCacheRevisionScope, extra = ''): string {
  return `SELECT
    r.${scope} AS rev,
    o.${scope} AS own,
    (SELECT data_version FROM pragma_data_version) AS dv,
    (SELECT schema_version FROM pragma_schema_version) AS sv${extra}
   FROM main.orchestration_cache_revisions r
   JOIN temp.orchestration_cache_own_revisions o ON o.id = 1
   WHERE r.id = 1`
}

const READ_SCOPE_SQL: Record<OrchestrationCacheRevisionScope, string> = {
  projection_facts: scopeReadSql('projection_facts'),
  agent_sender_history: scopeReadSql('agent_sender_history'),
  agent_sender_principals: scopeReadSql('agent_sender_principals'),
  linked_worker_states: scopeReadSql('linked_worker_states')
}

const READ_AGENT_SENDER_SCOPES_SQL = `SELECT
  r.agent_sender_history AS h_rev,
  o.agent_sender_history AS h_own,
  r.agent_sender_principals AS p_rev,
  o.agent_sender_principals AS p_own,
  (SELECT data_version FROM pragma_data_version) AS dv,
  (SELECT schema_version FROM pragma_schema_version) AS sv
 FROM main.orchestration_cache_revisions r
 JOIN temp.orchestration_cache_own_revisions o ON o.id = 1
 WHERE r.id = 1`

function readScopeRow(db: Database.Database, sql: string): SqliteRow | undefined {
  if (!ensureOwnRevisionTracker(db)) {
    return undefined
  }
  try {
    return db.prepare(sql).get()
  } catch {
    return undefined
  }
}

function scopeVersion(
  db: Database.Database,
  scope: OrchestrationCacheRevisionScope,
  row: SqliteRow | undefined
): string {
  const state = stateFor(db)
  if (row && typeof row.dv === 'number' && typeof row.sv === 'number') {
    try {
      if (
        isNonNegativeSafeInteger(row.rev) &&
        isNonNegativeSafeInteger(row.own) &&
        triggersAreIntact(db, state, row.sv)
      ) {
        return formatScopeVersion(state, scope, row.rev, row.own, row.sv)
      }
    } catch {
      return fallbackKey(db)
    }
    return `fallback:${row.dv}:${row.sv}`
  }
  return fallbackKey(db)
}

export function createProjectionDebtReader(debtSql: string) {
  const sql = scopeReadSql('projection_facts', `, (${debtSql}) AS queued`)
  return (db: Database.Database): { queued: boolean; version: string } => {
    const row = readScopeRow(db, sql)
    const queued = row?.queued ?? db.prepare(debtSql).get()?.queued
    return { queued: queued === 1, version: scopeVersion(db, 'projection_facts', row) }
  }
}

/**
 * Reads an opaque external-change version for `scope` that moves only when another connection
 * modifies a table watched by `scope`. Same-connection writes cancel out via `temp.own` so
 * connection-local incremental triggers stay intact. If the revision row/table or any persistent
 * trigger is missing or altered, or the external revision moved backwards, falls back or bumps
 * that scope's epoch so callers rebuild and never serve stale data.
 */
export function readOrchestrationCacheExternalVersion(
  db: Database.Database,
  scope: OrchestrationCacheRevisionScope
): string {
  return scopeVersion(db, scope, readScopeRow(db, READ_SCOPE_SQL[scope]))
}

/** Reads both agent-sender scopes (`history` and `principals`) in one consistent SQLite query. */
export function readAgentSenderExternalVersions(db: Database.Database): {
  history: string
  principals: string
} {
  const state = stateFor(db)
  if (!ensureOwnRevisionTracker(db)) {
    const key = fallbackKey(db)
    return { history: key, principals: key }
  }
  try {
    const row = db.prepare(READ_AGENT_SENDER_SCOPES_SQL).get()
    if (
      !row ||
      !isNonNegativeSafeInteger(row.h_rev) ||
      !isNonNegativeSafeInteger(row.h_own) ||
      !isNonNegativeSafeInteger(row.p_rev) ||
      !isNonNegativeSafeInteger(row.p_own) ||
      typeof row.dv !== 'number' ||
      typeof row.sv !== 'number'
    ) {
      const key = fallbackKey(db)
      return { history: key, principals: key }
    }
    if (!triggersAreIntact(db, state, row.sv)) {
      const key = `fallback:${row.dv}:${row.sv}`
      return { history: key, principals: key }
    }
    return {
      history: formatScopeVersion(state, 'agent_sender_history', row.h_rev, row.h_own, row.sv),
      principals: formatScopeVersion(state, 'agent_sender_principals', row.p_rev, row.p_own, row.sv)
    }
  } catch {
    const key = fallbackKey(db)
    return { history: key, principals: key }
  }
}
