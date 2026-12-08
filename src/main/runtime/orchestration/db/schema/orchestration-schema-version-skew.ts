import type Database from '../../../../sqlite/sync-database'

const POST_V6_COLUMNS = [
  ['messages', 'run_id'],
  ['messages', 'delivery_contract'],
  ['coordinator_runs', 'scheduler_lost_at'],
  ['tasks', 'run_id'],
  ['dispatch_contexts', 'run_id'],
  ['dispatch_contexts', 'contract_version'],
  ['dispatch_contexts', 'launch_token_hash'],
  ['dispatch_contexts', 'capability_hash'],
  ['dispatch_contexts', 'process_incarnation'],
  ['dispatch_contexts', 'capability_revoked_at'],
  ['decision_gates', 'run_id'],
  ['question_threads', 'run_id'],
  ['worker_dispatches', 'runtime_epoch'],
  ['federated_dispatches', 'to_home_imported_sequence'],
  ['remote_dispatch_attachments', 'to_worker_imported_sequence'],
  ['remote_dispatch_attachments', 'protocol_version'],
  ['federation_relay_items', 'dispatch_id'],
  ['remote_questions', 'message_id'],
  ['legacy_adoptions', 'source_run_id'],
  ['legacy_compatibility_principals', 'id'],
  ['legacy_operation_receipts', 'principal_id'],
  ['legacy_mail_receipts', 'principal_id']
] as const

const VERSIONED_POST_V6_COLUMNS = [
  { version: 27, table: 'federated_dispatches', column: 'to_home_acknowledged_sequence' },
  { version: 30, table: 'dispatch_contexts', column: 'depth' },
  { version: 30, table: 'remote_dispatch_attachments', column: 'depth' },
  { version: 31, table: 'dispatch_contexts', column: 'retry_of_dispatch_id' },
  { version: 31, table: 'dispatch_contexts', column: 'creator_dispatch_id' },
  { version: 31, table: 'dispatch_contexts', column: 'host_scope' },
  { version: 31, table: 'worker_terminal_resources', column: 'endpoint_id' },
  { version: 31, table: 'worker_terminal_resources', column: 'endpoint_incarnation' },
  // Version these probes or genuine v30 databases falsely replay from v6.
  { version: 32, table: 'worker_terminal_resources', column: 'recovery_attempt_count' },
  { version: 32, table: 'worker_terminal_resources', column: 'last_recovery_at' },
  { version: 33, table: 'messages', column: 'pointer_enter_pending' },
  { version: 34, table: 'deliveries', column: 'mailbox_handle' },
  { version: 36, table: 'dispatch_contexts', column: 'consumer_generation' },
  { version: 36, table: 'remote_dispatch_attachments', column: 'consumer_generation' },
  { version: 37, table: 'dispatch_contexts', column: 'creator_handle' },
  { version: 37, table: 'dispatch_contexts', column: 'creator_pane_key' },
  { version: 40, table: 'remote_dispatch_attachments', column: 'home_run_id' },
  { version: 42, table: 'runs', column: 'coordinator_orca_session_id' },
  { version: 42, table: 'runs', column: 'coordinator_orca_session_id_generation' },
  { version: 42, table: 'dispatch_contexts', column: 'assignee_orca_session_id' },
  { version: 42, table: 'dispatch_contexts', column: 'creator_orca_session_id' },
  { version: 44, table: 'worker_terminal_resources', column: 'auto_release_at' },
  { version: 44, table: 'worker_terminal_resources', column: 'auto_release_dispatch_id' },
  { version: 45, table: 'federated_dispatches', column: 'home_auto_release_at' },
  { version: 45, table: 'federated_dispatches', column: 'home_auto_release_state' },
  { version: 46, table: 'dispatch_contexts', column: 'follow_up_of_dispatch_id' },
  { version: 46, table: 'dispatch_contexts', column: 'follow_up_mail_at' },
  { version: 46, table: 'worker_terminal_resources', column: 'resume_session' },
  { version: 47, table: 'dispatch_contexts', column: 'creator_turn_source' },
  { version: 48, table: 'dispatch_contexts', column: 'origin_ref' },
  { version: 50, table: 'dispatch_contexts', column: 'for_message_id' },
  { version: 51, table: 'dispatch_contexts', column: 'chat_lineage' },
  { version: 52, table: 'dispatch_contexts', column: 'progress_note' },
  { version: 52, table: 'dispatch_contexts', column: 'progress_updated_at' },
  { version: 53, table: 'dispatch_contexts', column: 'brief_fetched_at' },
  { version: 53, table: 'dispatch_contexts', column: 'brief_context' },
  { version: 54, table: 'dispatch_contexts', column: 'acts_for' },
  { version: 55, table: 'dispatch_contexts', column: 'starter_person' },
  { version: 55, table: 'coordinator_runs', column: 'starter_person' },
  { version: 56, table: 'dispatch_contexts', column: 'knowledge_audience' },
  { version: 57, table: 'remote_placements', column: 'knowledge_audience' },
  { version: 57, table: 'remote_dispatches', column: 'knowledge_audience' },
  { version: 58, table: 'dispatch_contexts', column: 'knowledge_federated_origin' },
  { version: 58, table: 'remote_dispatch_attachments', column: 'knowledge_audience' },
  { version: 59, table: 'dispatch_contexts', column: 'knowledge_memory_flush' }
] as const

// v34 stamps can lack these repairs; v35 probes must verify their stored defaults.
const VERSIONED_POST_V6_COLUMN_DEFAULTS = [
  { version: 35, table: 'deliveries', column: 'mailbox_handle', defaultValue: "''" }
] as const

const VERSIONED_POST_V6_INDEX_PREDICATES = [
  { version: 35, index: 'idx_deliveries_one_outstanding', predicate: "mailbox_handle != ''" },
  {
    version: 35,
    index: 'idx_messages_pending_pointer_enter',
    predicate: 'pointer_enter_pending > 0'
  }
] as const

const POST_V6_INDEXES = [
  'idx_messages_run_sequence',
  'idx_messages_delivery_contract',
  'idx_tasks_run_status',
  'idx_dispatch_run_status',
  'idx_gates_run_status',
  'idx_runs_coordinator_pane',
  'idx_deliveries_one_outstanding',
  'idx_deliveries_run_created',
  'idx_questions_dispatch_status',
  'idx_federation_relay_pending',
  'idx_remote_questions_dispatch_status'
] as const

function hasOrchestrationColumn(db: Database.Database, table: string, column: string): boolean {
  const rows = db.pragma(`table_info(${table})`) as { name: string }[]
  return rows.some((row) => row.name === column)
}

function hasNotNullOrchestrationColumn(
  db: Database.Database,
  table: string,
  column: string
): boolean {
  const rows = db.pragma(`table_info(${table})`) as { name: string; notnull: number }[]
  return rows.some((row) => row.name === column && row.notnull === 1)
}

function hasOrchestrationColumnDefault(
  db: Database.Database,
  table: string,
  column: string,
  defaultValue: string
): boolean {
  const rows = db.pragma(`table_info(${table})`) as { name: string; dflt_value: unknown }[]
  return rows.some((row) => row.name === column && row.dflt_value === defaultValue)
}

function hasOrchestrationIndex(db: Database.Database, index: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(index)
}

function hasOrchestrationIndexPredicate(
  db: Database.Database,
  index: string,
  predicate: string
): boolean {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
    .get(index) as { sql: string | null } | undefined
  return !!row?.sql?.includes(predicate)
}

function messagesAllowQuestions(db: Database.Database): boolean {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages'")
    .get() as { sql: string } | undefined
  return !!row && row.sql.includes("'question'")
}

function hasConsistentLegacyAdoption(db: Database.Database): boolean {
  const sourceRunId = 'run_legacy_local'
  // Misfiled federated mail is not evidence of a pre-Runs database.
  const notFederatedMailbox = (handle: string): string =>
    `NOT EXISTS (SELECT 1 FROM remote_dispatch_attachments AS attachment
      WHERE 'dispatch:' || attachment.dispatch_id = ${handle})`
  const deliveryFilter = hasOrchestrationColumn(db, 'deliveries', 'mailbox_handle')
    ? ` AND ${notFederatedMailbox('mailbox_handle')}`
    : ''
  const sourceGraph = db
    .prepare(
      `SELECT 1
       WHERE EXISTS(SELECT 1 FROM tasks WHERE run_id = ?)
          OR EXISTS(SELECT 1 FROM dispatch_contexts WHERE run_id = ?)
          OR EXISTS(SELECT 1 FROM decision_gates WHERE run_id = ?)
          OR EXISTS(SELECT 1 FROM messages WHERE run_id = ? AND ${notFederatedMailbox('to_handle')})
          OR EXISTS(SELECT 1 FROM question_threads WHERE run_id = ?)
          OR EXISTS(SELECT 1 FROM deliveries WHERE run_id = ?${deliveryFilter})`
    )
    .get(sourceRunId, sourceRunId, sourceRunId, sourceRunId, sourceRunId, sourceRunId)
  const adoption = db
    .prepare('SELECT adopted_run_id FROM legacy_adoptions WHERE source_run_id = ?')
    .get(sourceRunId) as { adopted_run_id: string } | undefined
  if (sourceGraph) {
    return false
  }
  if (adoption) {
    return Boolean(
      db.prepare('SELECT 1 FROM runs WHERE id = ? AND legacy = 0').get(adoption.adopted_run_id)
    )
  }
  return true
}

// From v51 on every step only adds a column it finds missing, so a database missing one of these
// (an earlier sharing build stamped v52 with acts_for but not main's progress columns) resumes just
// before that column's step instead of replaying old migrations over its live data.
const ADD_MISSING_COLUMN_STEPS_FROM = 51

/** Where a stamp's migration resumes: the stamp, or just before the earliest add-a-column step whose
 *  column it lacks; null when anything older is missing. */
function postV6ResumeStep(db: Database.Database, storedVersion: number): number | null {
  const missing = VERSIONED_POST_V6_COLUMNS.filter(
    ({ version, table, column }) =>
      version <= storedVersion && !hasOrchestrationColumn(db, table, column)
  ).map(({ version }) => version)
  const complete =
    missing.every((version) => version >= ADD_MISSING_COLUMN_STEPS_FROM) &&
    POST_V6_COLUMNS.every(([table, column]) => hasOrchestrationColumn(db, table, column)) &&
    (storedVersion < 34 || hasNotNullOrchestrationColumn(db, 'deliveries', 'mailbox_handle')) &&
    VERSIONED_POST_V6_COLUMN_DEFAULTS.every(
      ({ version, table, column, defaultValue }) =>
        storedVersion < version || hasOrchestrationColumnDefault(db, table, column, defaultValue)
    ) &&
    VERSIONED_POST_V6_INDEX_PREDICATES.every(
      ({ version, index, predicate }) =>
        storedVersion < version || hasOrchestrationIndexPredicate(db, index, predicate)
    ) &&
    POST_V6_INDEXES.every((index) => hasOrchestrationIndex(db, index)) &&
    messagesAllowQuestions(db) &&
    hasConsistentLegacyAdoption(db)
  return complete ? Math.min(storedVersion, ...missing.map((version) => version - 1)) : null
}

export function resolveOrchestrationMigrationStartVersion(
  db: Database.Database,
  storedVersion: number,
  schemaVersion: number
): number {
  if (storedVersion > schemaVersion) {
    return storedVersion
  }
  // Pre-Run databases may claim post-v6 versions while retaining the old tables.
  return postV6ResumeStep(db, storedVersion) ?? Math.min(storedVersion, schemaVersion, 6)
}
