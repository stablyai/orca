export type OrchestrationCacheRevisionScope =
  | 'projection_facts'
  | 'agent_sender_history'
  | 'agent_sender_principals'
  | 'linked_worker_states'

export const CACHE_REVISION_TRIGGER_PREFIX = 'orch_cache_rev_'

const DISPATCH_SENDER_CHANGED = `OLD.status IS NOT NEW.status OR OLD.assignee_handle IS NOT NEW.assignee_handle
  OR OLD.assignee_pane_key IS NOT NEW.assignee_pane_key OR OLD.assignee_orca_session_id IS NOT NEW.assignee_orca_session_id
  OR OLD.follow_up_of_dispatch_id IS NOT NEW.follow_up_of_dispatch_id OR OLD.process_incarnation IS NOT NEW.process_incarnation
  OR OLD.host_scope IS NOT NEW.host_scope OR OLD.launch_token_hash IS NOT NEW.launch_token_hash`

const RESOURCE_SENDER_CHANGED = `OLD.owner_dispatch_id IS NOT NEW.owner_dispatch_id OR OLD.origin_dispatch_id IS NOT NEW.origin_dispatch_id
  OR OLD.pane_key IS NOT NEW.pane_key OR OLD.terminal_handle IS NOT NEW.terminal_handle
  OR OLD.prior_owner_dispatch_ids IS NOT NEW.prior_owner_dispatch_ids OR OLD.ownership_state IS NOT NEW.ownership_state
  OR OLD.release_state IS NOT NEW.release_state OR OLD.retained_reason IS NOT NEW.retained_reason
  OR OLD.process_incarnation IS NOT NEW.process_incarnation OR OLD.host_scope IS NOT NEW.host_scope`

function bumpSql(updates: readonly string[]): string {
  return `UPDATE orchestration_cache_revisions SET ${updates.join(', ')} WHERE id = 1;`
}

type TriggerSpec = {
  name: string
  event: string
  table: string
  when?: string
  body: string
}

function tableTriggers(
  table: string,
  scopes: readonly OrchestrationCacheRevisionScope[]
): TriggerSpec[] {
  const body = bumpSql(scopes.map((scope) => `${scope} = ${scope} + 1`))
  return (['insert', 'update', 'delete'] as const).map((kind) => ({
    name: `${CACHE_REVISION_TRIGGER_PREFIX}${table}_${kind}`,
    event: kind.toUpperCase(),
    table,
    body
  }))
}

const PERSISTENT_TRIGGERS: readonly TriggerSpec[] = [
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}dispatch_contexts_insert`,
    event: 'INSERT',
    table: 'dispatch_contexts',
    body: bumpSql([
      'projection_facts = projection_facts + 1',
      'agent_sender_history = agent_sender_history + 1',
      'linked_worker_states = linked_worker_states + 1'
    ])
  },
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}dispatch_contexts_update`,
    event: 'UPDATE',
    table: 'dispatch_contexts',
    body: bumpSql([
      'projection_facts = projection_facts + 1',
      `agent_sender_history = agent_sender_history + CASE WHEN ${DISPATCH_SENDER_CHANGED} THEN 1 ELSE 0 END`,
      'linked_worker_states = linked_worker_states + 1'
    ])
  },
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}dispatch_contexts_delete`,
    event: 'DELETE',
    table: 'dispatch_contexts',
    body: bumpSql([
      'projection_facts = projection_facts + 1',
      'agent_sender_history = agent_sender_history + 1',
      'linked_worker_states = linked_worker_states + 1'
    ])
  },
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}worker_dispatches_insert`,
    event: 'INSERT',
    table: 'worker_dispatches',
    body: bumpSql([
      'projection_facts = projection_facts + 1',
      'agent_sender_history = agent_sender_history + 1',
      'linked_worker_states = linked_worker_states + 1'
    ])
  },
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}worker_dispatches_update`,
    event: 'UPDATE',
    table: 'worker_dispatches',
    body: bumpSql([
      'projection_facts = projection_facts + 1',
      'agent_sender_history = agent_sender_history + CASE WHEN OLD.start_options IS NOT NEW.start_options THEN 1 ELSE 0 END',
      'linked_worker_states = linked_worker_states + 1'
    ])
  },
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}worker_dispatches_delete`,
    event: 'DELETE',
    table: 'worker_dispatches',
    body: bumpSql([
      'projection_facts = projection_facts + 1',
      'agent_sender_history = agent_sender_history + 1',
      'linked_worker_states = linked_worker_states + 1'
    ])
  },
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}worker_terminal_resources_insert`,
    event: 'INSERT',
    table: 'worker_terminal_resources',
    body: bumpSql([
      'projection_facts = projection_facts + 1',
      'agent_sender_history = agent_sender_history + 1',
      'linked_worker_states = linked_worker_states + 1'
    ])
  },
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}worker_terminal_resources_update`,
    event: 'UPDATE',
    table: 'worker_terminal_resources',
    body: bumpSql([
      'projection_facts = projection_facts + 1',
      `agent_sender_history = agent_sender_history + CASE WHEN ${RESOURCE_SENDER_CHANGED} THEN 1 ELSE 0 END`,
      'linked_worker_states = linked_worker_states + 1'
    ])
  },
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}worker_terminal_resources_delete`,
    event: 'DELETE',
    table: 'worker_terminal_resources',
    body: bumpSql([
      'projection_facts = projection_facts + 1',
      'agent_sender_history = agent_sender_history + 1',
      'linked_worker_states = linked_worker_states + 1'
    ])
  },
  ...tableTriggers('tasks', ['projection_facts', 'linked_worker_states']),
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}federated_dispatches_insert`,
    event: 'INSERT',
    table: 'federated_dispatches',
    body: bumpSql([
      'agent_sender_principals = agent_sender_principals + 1',
      'linked_worker_states = linked_worker_states + 1'
    ])
  },
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}federated_dispatches_update`,
    event: 'UPDATE',
    table: 'federated_dispatches',
    body: bumpSql([
      'agent_sender_principals = agent_sender_principals + CASE WHEN OLD.environment_id IS NOT NEW.environment_id THEN 1 ELSE 0 END',
      'linked_worker_states = linked_worker_states + 1'
    ])
  },
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}federated_dispatches_delete`,
    event: 'DELETE',
    table: 'federated_dispatches',
    body: bumpSql([
      'agent_sender_principals = agent_sender_principals + 1',
      'linked_worker_states = linked_worker_states + 1'
    ])
  },
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}remote_dispatch_attachments_insert`,
    event: 'INSERT',
    table: 'remote_dispatch_attachments',
    body: bumpSql(['agent_sender_history = agent_sender_history + 1'])
  },
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}remote_dispatch_attachments_update`,
    event: 'UPDATE OF state, pane_key, home_peer_fingerprint, process_incarnation',
    table: 'remote_dispatch_attachments',
    body: bumpSql(['agent_sender_history = agent_sender_history + 1'])
  },
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}remote_dispatch_attachments_delete`,
    event: 'DELETE',
    table: 'remote_dispatch_attachments',
    body: bumpSql(['agent_sender_history = agent_sender_history + 1'])
  },
  ...tableTriggers('runs', ['projection_facts']),
  ...tableTriggers('coordinator_runs', ['projection_facts']),
  ...tableTriggers('attempt_observation_facts', ['projection_facts', 'linked_worker_states']),
  ...tableTriggers('question_threads', ['projection_facts']),
  ...tableTriggers('decision_gates', ['projection_facts']),
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}messages_insert`,
    event: 'INSERT',
    table: 'messages',
    when: `substr(NEW.to_handle, 1, 9) = 'dispatch:' AND (NEW.type <> 'heartbeat' OR NEW.delivery_contract = 'current_delivery')`,
    body: bumpSql(['projection_facts = projection_facts + 1'])
  },
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}messages_update`,
    event: 'UPDATE OF run_id, to_handle, read, delivery_contract, type',
    table: 'messages',
    when: `(substr(NEW.to_handle, 1, 9) = 'dispatch:' AND (NEW.type <> 'heartbeat' OR NEW.delivery_contract = 'current_delivery'))
      OR (substr(OLD.to_handle, 1, 9) = 'dispatch:' AND (OLD.type <> 'heartbeat' OR OLD.delivery_contract = 'current_delivery'))`,
    body: bumpSql(['projection_facts = projection_facts + 1'])
  },
  {
    name: `${CACHE_REVISION_TRIGGER_PREFIX}messages_delete`,
    event: 'DELETE',
    table: 'messages',
    when: `substr(OLD.to_handle, 1, 9) = 'dispatch:' AND (OLD.type <> 'heartbeat' OR OLD.delivery_contract = 'current_delivery')`,
    body: bumpSql(['projection_facts = projection_facts + 1'])
  }
]

export function normalizeTriggerSql(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim()
}

function createTriggerSql(t: TriggerSpec): string {
  return `CREATE TRIGGER ${t.name} AFTER ${t.event} ON ${t.table}${t.when ? ` WHEN ${t.when}` : ''} BEGIN ${t.body} END`
}

export const EXPECTED_CACHE_REVISION_TRIGGERS: ReadonlyMap<string, string> = new Map(
  PERSISTENT_TRIGGERS.map((t) => [t.name, normalizeTriggerSql(createTriggerSql(t))])
)

export const CACHE_REVISIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS orchestration_cache_revisions (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  projection_facts INTEGER NOT NULL DEFAULT 0,
  agent_sender_history INTEGER NOT NULL DEFAULT 0,
  agent_sender_principals INTEGER NOT NULL DEFAULT 0,
  linked_worker_states INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
INSERT OR IGNORE INTO orchestration_cache_revisions (id) VALUES (1);
`

export const DROP_CACHE_REVISION_TRIGGERS_SQL = PERSISTENT_TRIGGERS.map(
  (t) => `DROP TRIGGER IF EXISTS ${t.name};`
).join('\n')

export const RECREATE_CACHE_REVISION_TRIGGERS_SQL = PERSISTENT_TRIGGERS.map(
  (t) => `DROP TRIGGER IF EXISTS ${t.name};\n${createTriggerSql(t)};`
).join('\n')

export const TEMP_OWN_REVISIONS_SQL = `
CREATE TEMP TABLE IF NOT EXISTS orchestration_cache_own_revisions (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  projection_facts INTEGER NOT NULL DEFAULT 0,
  agent_sender_history INTEGER NOT NULL DEFAULT 0,
  agent_sender_principals INTEGER NOT NULL DEFAULT 0,
  linked_worker_states INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
INSERT OR IGNORE INTO temp.orchestration_cache_own_revisions (id) VALUES (1);
CREATE TEMP TRIGGER IF NOT EXISTS orchestration_cache_own_revisions_update
AFTER UPDATE ON main.orchestration_cache_revisions
WHEN NEW.id = 1
BEGIN
  UPDATE orchestration_cache_own_revisions
  SET
    projection_facts = projection_facts + (NEW.projection_facts - OLD.projection_facts),
    agent_sender_history = agent_sender_history + (NEW.agent_sender_history - OLD.agent_sender_history),
    agent_sender_principals = agent_sender_principals + (NEW.agent_sender_principals - OLD.agent_sender_principals),
    linked_worker_states = linked_worker_states + (NEW.linked_worker_states - OLD.linked_worker_states)
  WHERE id = 1;
END;
`
