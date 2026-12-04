import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { projectionMutationTriggers } from '../orchestration/db/projection-mutation-triggers'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import {
  readAgentSenderExternalVersions,
  readOrchestrationCacheExternalVersion
} from '../orchestration/db/cache-revisions/orchestration-cache-revisions'
import { tolerant } from './agent-sender-row-decoding'

const GENERATION_NOTICE_FUNCTION = 'orca_agent_sender_generation_changed'

const dirtyRow = lazyZodSchema(() =>
  z.object({ kind: z.enum(['pane', 'dispatch']), key: z.string() })
)

/** Per table: the columns whose change can change a sender, and the pane and Dispatch keys a
 *  row's old and new values name, so a write marks exactly the history it can affect. */
const HISTORY_TRIGGERS = [
  {
    table: 'dispatch_contexts',
    columns:
      'status, assignee_handle, assignee_pane_key, assignee_orca_session_id, follow_up_of_dispatch_id, process_incarnation, host_scope, launch_token_hash',
    panes: ['assignee_pane_key'],
    // Its own row, and its parent's follow-up lookup.
    dispatches: ['id', 'follow_up_of_dispatch_id']
  },
  {
    table: 'worker_terminal_resources',
    columns:
      'owner_dispatch_id, origin_dispatch_id, pane_key, terminal_handle, prior_owner_dispatch_ids, ownership_state, release_state, retained_reason, process_incarnation, host_scope',
    panes: ['pane_key'],
    // Former owners enter the graph through pane slices, which invalidate both sets of aliases.
    dispatches: ['owner_dispatch_id', 'origin_dispatch_id']
  },
  {
    table: 'worker_dispatches',
    columns: 'start_options',
    panes: [],
    dispatches: ['dispatch_id']
  },
  {
    table: 'remote_dispatch_attachments',
    columns: 'state, pane_key, home_peer_fingerprint, process_incarnation',
    panes: ['pane_key'],
    dispatches: []
  }
] as const

function markDirty(row: 'NEW' | 'OLD', trigger: (typeof HISTORY_TRIGGERS)[number]): string {
  const keys = [
    ...trigger.panes.map((column) => `SELECT 'pane' AS kind, ${row}.${column} AS key`),
    ...trigger.dispatches.map((column) => `SELECT 'dispatch' AS kind, ${row}.${column} AS key`)
  ]
  return `INSERT OR IGNORE INTO agent_sender_dirty (kind, key)
  SELECT kind, key FROM (${keys.join(' UNION ALL ')}) AS changed WHERE key IS NOT NULL AND EXISTS (
    SELECT 1 FROM temp.agent_sender_tracked AS tracked
    WHERE tracked.kind = changed.kind AND tracked.key = changed.key);`
}

// Trigger bodies may not qualify the tables they write (SQLite 3.51 and older reject it); a TEMP
// trigger finds its TEMP tables first, and no main table shares these names.
// Why connection-local triggers: identity follows writes to the facts the history reads, from any
// writer on this connection, never heartbeats, receipts, read marks or mail; they roll back with
// their write, and nothing persists for older builds.
const GENERATION_SQL = `
CREATE TEMP TABLE IF NOT EXISTS agent_sender_generation (
  history INTEGER NOT NULL, principals INTEGER NOT NULL);
INSERT INTO temp.agent_sender_generation SELECT 0, 0
  WHERE NOT EXISTS (SELECT 1 FROM temp.agent_sender_generation);
CREATE TEMP TABLE IF NOT EXISTS agent_sender_tracked (
  kind TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (kind, key)) WITHOUT ROWID;
CREATE TEMP TABLE IF NOT EXISTS agent_sender_dirty (
  kind TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (kind, key)) WITHOUT ROWID;
${projectionMutationTriggers(
  'agent_sender',
  HISTORY_TRIGGERS.map((trigger) => ({
    table: trigger.table,
    columns: trigger.columns,
    mark: (row) => markDirty(row, trigger)
  })),
  `UPDATE agent_sender_generation SET history = history + 1; SELECT ${GENERATION_NOTICE_FUNCTION}(0);`
)}
${['insert', 'delete', 'update']
  .map(
    (name) => `CREATE TEMP TRIGGER IF NOT EXISTS agent_sender_federated_dispatches_${name}
AFTER ${name === 'update' ? 'UPDATE OF environment_id' : name.toUpperCase()} ON main.federated_dispatches
BEGIN UPDATE agent_sender_generation SET principals = principals + 1; SELECT ${GENERATION_NOTICE_FUNCTION}(1); END;`
  )
  .join('\n')}`

export type AgentSenderGeneration = { history: string; principals: string }
export type AgentSenderTriggerRevisions = { readonly history: number; readonly principals: number }

type TriggerState = { history: number; principals: number }
const triggerStates = new WeakMap<OrchestrationDb, TriggerState>()

/** Install the triggers and their synchronous JS bump notice once per connection. */
export function ensureAgentSenderTriggersInstalled(
  db: OrchestrationDb
): AgentSenderTriggerRevisions {
  const existing = triggerStates.get(db)
  if (existing) {
    return existing
  }
  const state: TriggerState = { history: 0, principals: 0 }
  db.db.function(GENERATION_NOTICE_FUNCTION, (kind: unknown) => {
    if (kind === 1) {
      state.principals++
    } else {
      state.history++
    }
    return null
  })
  db.db.exec(GENERATION_SQL)
  triggerStates.set(db, state)
  return state
}

/** O(1) in-memory revisions bumped by same-connection triggers; null before triggers install. */
export function readAgentSenderTriggerRevisions(
  db: OrchestrationDb
): AgentSenderTriggerRevisions | null {
  return triggerStates.get(db) ?? null
}

function parseGenerationRow(row: unknown): {
  history: number
  principals: number
} {
  if (
    typeof row === 'object' &&
    row !== null &&
    'history' in row &&
    'principals' in row &&
    typeof row.history === 'number' &&
    typeof row.principals === 'number'
  ) {
    return {
      history: row.history,
      principals: row.principals
    }
  }
  throw new Error('Unexpected agent_sender_generation row')
}

/** Logical external revisions for agent-sender tables, moving only on other connections' watched writes. */
export function readAgentSenderExternalRevisions(db: OrchestrationDb): {
  history: string
  principals: string
} {
  return readAgentSenderExternalVersions(db.db)
}

/** Logical external revision for federated_dispatches principals. */
export function readAgentSenderPrincipalsExternalVersion(db: OrchestrationDb): string {
  return readOrchestrationCacheExternalVersion(db.db, 'agent_sender_principals')
}

export type AgentSenderGenerationSnapshot = {
  generation: AgentSenderGeneration
  externalHistory: string
  externalPrincipals: string
}

/** Install the triggers once per connection, then read the generations they keep plus logical
 *  external revisions that move only for other connections' watched-table commits. */
export function readAgentSenderGenerationSnapshot(
  db: OrchestrationDb,
  install: boolean
): AgentSenderGenerationSnapshot {
  if (install || !triggerStates.has(db)) {
    ensureAgentSenderTriggersInstalled(db)
  }
  const external = readAgentSenderExternalRevisions(db)
  const row = parseGenerationRow(
    db.db.prepare('SELECT history, principals FROM temp.agent_sender_generation').get()
  )
  return {
    generation: {
      history: `${row.history}:${external.history}`,
      principals: `${row.principals}:${external.principals}`
    },
    externalHistory: external.history,
    externalPrincipals: external.principals
  }
}

/** Install the triggers once per connection, then read the generations they keep. data_version
 *  moves only for other connections' commits, which the triggers can't see. */
export function readAgentSenderGeneration(
  db: OrchestrationDb,
  install: boolean
): AgentSenderGeneration {
  return readAgentSenderGenerationSnapshot(db, install).generation
}

/** The panes (`p:`) and Dispatch ids (`d:`) writes on this connection marked since the last clear. */
export function readAgentSenderDirtyKeys(db: OrchestrationDb): Set<string> {
  const rows = db.db.prepare('SELECT kind, key FROM temp.agent_sender_dirty').all()
  return new Set(
    tolerant(dirtyRow, rows).map(({ kind, key }) => `${kind === 'pane' ? 'p' : 'd'}:${key}`)
  )
}

/** Only once the history read them all: a failed refresh leaves every key for the next. */
export function clearAgentSenderDirtyKeys(db: OrchestrationDb): void {
  db.db.prepare('DELETE FROM temp.agent_sender_dirty').run()
}

/** Track only current direct dependencies; misses occupy one slot until their owner dies. */
export function trackAgentSenderHistoryKeys(
  db: OrchestrationDb,
  panes: Iterable<string>,
  dispatches: Iterable<string>,
  previous?: Set<string>
): void {
  const next = new Set([
    ...[...panes].map((key) => `p:${key}`),
    ...[...dispatches].map((id) => `d:${id}`)
  ])
  if (!previous) {
    db.db.prepare('DELETE FROM temp.agent_sender_tracked').run()
  }
  const insert = db.db.prepare('INSERT OR IGNORE INTO temp.agent_sender_tracked VALUES (?, ?)')
  const remove = db.db.prepare('DELETE FROM temp.agent_sender_tracked WHERE kind = ? AND key = ?')
  const parts = (key: string) => [key.startsWith('p:') ? 'pane' : 'dispatch', key.slice(2)]
  for (const key of next) {
    if (!previous?.has(key)) {
      insert.run(...parts(key))
    }
  }
  for (const key of previous ?? []) {
    if (!next.has(key)) {
      remove.run(...parts(key))
    }
  }
}

/** An unowned projection retains no event backlog; the next owner starts from current facts. */
export function releaseAgentSenderHistoryKeys(db: OrchestrationDb): void {
  db.db.prepare('DELETE FROM temp.agent_sender_tracked').run()
  clearAgentSenderDirtyKeys(db)
}
