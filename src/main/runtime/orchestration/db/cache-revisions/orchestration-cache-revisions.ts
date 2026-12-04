import type Database from '../../../../sqlite/sync-database'
import {
  CACHE_REVISIONS_INSTALL_SQL,
  CACHE_REVISION_TRIGGER_PREFIX,
  EXPECTED_CACHE_REVISION_TRIGGER_COUNT,
  TEMP_OWN_REVISIONS_SQL,
  type OrchestrationCacheRevisionScope
} from './orchestration-cache-revision-schema'

export type { OrchestrationCacheRevisionScope }

type ConnectionState = {
  tempInstalled: boolean
  verifiedSchemaVersion: number | null
  triggersIntact: boolean
  lastMainRev: Record<OrchestrationCacheRevisionScope, number>
  behindEpoch: number
}

const connectionStates = new WeakMap<Database.Database, ConnectionState>()

function stateFor(db: Database.Database): ConnectionState {
  let state = connectionStates.get(db)
  if (!state) {
    state = {
      tempInstalled: false,
      verifiedSchemaVersion: null,
      triggersIntact: false,
      lastMainRev: {
        projection_facts: -1,
        agent_sender_history: -1,
        agent_sender_principals: -1,
        linked_worker_states: -1
      },
      behindEpoch: 0
    }
    connectionStates.set(db, state)
  }
  return state
}

/** Installs the persistent single-row revision table and write triggers (O(1), no index builds). */
export function installOrchestrationCacheRevisions(db: Database.Database): void {
  db.exec(CACHE_REVISIONS_INSTALL_SQL)
  ensureOwnRevisionTracker(db)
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

function verifyTriggersIntact(db: Database.Database): boolean {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count FROM main.sqlite_master
       WHERE type = 'trigger' AND name LIKE '${CACHE_REVISION_TRIGGER_PREFIX}%'`
    )
    .get()
  return Number(row?.count) === EXPECTED_CACHE_REVISION_TRIGGER_COUNT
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

function scopeReadSql(scope: OrchestrationCacheRevisionScope): string {
  return `SELECT
    r.${scope} AS rev,
    o.${scope} AS own,
    (SELECT data_version FROM pragma_data_version) AS dv,
    (SELECT schema_version FROM pragma_schema_version) AS sv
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

/**
 * Reads an opaque external-change version for `scope` that moves only when another connection
 * modifies a table watched by `scope`. Same-connection writes cancel out via `temp.own` so
 * connection-local incremental triggers stay intact. If the revision row/table or any persistent
 * trigger is missing, or the revision went backwards after a crash/downgrade, falls back or bumps
 * epoch so callers rebuild and never serve stale data.
 */
export function readOrchestrationCacheExternalVersion(
  db: Database.Database,
  scope: OrchestrationCacheRevisionScope
): string {
  const state = stateFor(db)
  if (!ensureOwnRevisionTracker(db)) {
    return fallbackKey(db)
  }
  try {
    const row = db.prepare(READ_SCOPE_SQL[scope]).get()
    if (
      !row ||
      typeof row.rev !== 'number' ||
      !Number.isFinite(row.rev) ||
      typeof row.own !== 'number' ||
      !Number.isFinite(row.own) ||
      typeof row.dv !== 'number' ||
      typeof row.sv !== 'number'
    ) {
      return fallbackKey(db)
    }
    if (state.verifiedSchemaVersion !== row.sv) {
      state.triggersIntact = verifyTriggersIntact(db)
      state.verifiedSchemaVersion = row.sv
    }
    if (!state.triggersIntact) {
      return `fallback:${row.dv}:${row.sv}`
    }
    if (row.rev < state.lastMainRev[scope]) {
      // Revision moved backwards (e.g. crash/downgrade/restore): force a rebuild even if rev - own collides.
      state.behindEpoch += 1
    }
    if (!db.isTransaction) {
      state.lastMainRev[scope] = row.rev
    }
    return `rev:${row.rev - row.own}:${row.sv}:${state.behindEpoch}`
  } catch {
    return fallbackKey(db)
  }
}

/** Reads both agent-sender scopes (`history` and `principals`) in one helper. */
export function readAgentSenderExternalVersions(db: Database.Database): {
  history: string
  principals: string
} {
  return {
    history: readOrchestrationCacheExternalVersion(db, 'agent_sender_history'),
    principals: readOrchestrationCacheExternalVersion(db, 'agent_sender_principals')
  }
}
