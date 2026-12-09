import type { OrcaRuntimeService } from './orca-runtime'
import type { OrchestrationDb } from './orchestration/db/orchestration-db'

export function installBotBudgetActiveWorkIndexes(db: OrchestrationDb['db']): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_worker_terminal_budget_active
      ON worker_terminal_resources(owner_dispatch_id) WHERE release_state <> 'released';
    CREATE INDEX IF NOT EXISTS idx_remote_placement_budget_reserved
      ON remote_placements(task_id) WHERE state='reserved' AND never_sent_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_remote_placement_budget_unknown
      ON remote_placements(task_id) WHERE state='accepted' AND dispatch_id IS NULL AND never_sent_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_remote_placement_budget_dispatch
      ON remote_placements(dispatch_id) WHERE state='accepted' AND never_sent_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_remote_dispatch_budget_active
      ON remote_dispatches(dispatch_id) WHERE worker_state IS NULL OR worker_state NOT IN ('failed','stopped');
  `)
}

export function activeBotBudgetDispatchIds(db: OrchestrationDb): string[] {
  return db.db
    .prepare(`SELECT id FROM dispatch_contexts INDEXED BY idx_dispatch_status WHERE status IN ('pending','dispatched')
    UNION SELECT owner_dispatch_id AS id FROM worker_terminal_resources INDEXED BY idx_worker_terminal_budget_active WHERE release_state <> 'released'`)
    .all()
    .flatMap((row) => (typeof row.id === 'string' ? [row.id] : []))
}

export type BotBudgetRemoteWork = {
  taskId: string
  requestKey: string
  sendAttempt: number
  creatorSessionId: string | null
  creatorHandle: string | null
  creatorPaneKey: string | null
}

export function activeBotBudgetRemoteWork(db: OrchestrationDb): BotBudgetRemoteWork[] {
  const columns =
    'p.task_id,p.request_key,p.send_attempt,p.creator_orca_session_id,p.creator_handle,p.creator_pane_key'
  return db.db
    .prepare(`
    SELECT ${columns} FROM remote_placements p INDEXED BY idx_remote_placement_budget_reserved
      WHERE p.state='reserved' AND p.never_sent_at IS NULL
    UNION ALL SELECT ${columns} FROM remote_dispatches r INDEXED BY idx_remote_dispatch_budget_active
      CROSS JOIN remote_placements p INDEXED BY idx_remote_placement_budget_dispatch ON p.dispatch_id=r.dispatch_id
      WHERE p.state='accepted' AND p.never_sent_at IS NULL
        AND (r.worker_state IS NULL OR r.worker_state NOT IN ('failed','stopped'))
    UNION ALL SELECT ${columns} FROM remote_placements p INDEXED BY idx_remote_placement_budget_unknown
      WHERE p.state='accepted' AND p.dispatch_id IS NULL AND p.never_sent_at IS NULL
  `)
    .all()
    .flatMap((row) =>
      typeof row.task_id === 'string' && typeof row.request_key === 'string'
        ? [
            {
              taskId: row.task_id,
              requestKey: row.request_key,
              sendAttempt: Number(row.send_attempt),
              creatorSessionId:
                typeof row.creator_orca_session_id === 'string'
                  ? row.creator_orca_session_id
                  : null,
              creatorHandle: typeof row.creator_handle === 'string' ? row.creator_handle : null,
              creatorPaneKey: typeof row.creator_pane_key === 'string' ? row.creator_pane_key : null
            }
          ]
        : []
    )
}

export function botBudgetRemoteWorkEnded(db: OrchestrationDb, sourceId: string): boolean {
  if (!sourceId.startsWith('remote-task:')) {
    return false
  }
  const suffix = sourceId.slice('remote-task:'.length)
  const colon = suffix.indexOf(':')
  if (colon < 1) {
    return false
  }
  const row = db.db
    .prepare(`SELECT p.task_id,p.request_key,p.state,p.never_sent_at,r.worker_state
    FROM remote_placements p LEFT JOIN remote_dispatches r ON r.dispatch_id=p.dispatch_id WHERE p.task_id=?`)
    .get(suffix.slice(0, colon))
  return Boolean(
    row &&
    `remote-task:${String(row.task_id)}:${String(row.request_key)}` === sourceId &&
    (row.never_sent_at !== null ||
      (row.state === 'accepted' && ['failed', 'stopped'].includes(String(row.worker_state))))
  )
}

export function botBudgetRemoteAttemptCurrent(
  db: OrchestrationDb,
  taskId: string,
  requestKey: string
): boolean {
  return Boolean(
    db.db
      .prepare('SELECT 1 FROM remote_placements WHERE task_id=? AND request_key=?')
      .get(taskId, requestKey)
  )
}

export async function settlePriorBotBudgetRemoteAttempt(
  runtime: OrcaRuntimeService,
  taskId: string,
  nextKey: string
): Promise<void> {
  const observedAt = Date.now()
  const db = runtime.getExistingOrchestrationDbForReceipts()
  const row = db?.db
    .prepare('SELECT request_key FROM remote_placements WHERE task_id=?')
    .get(taskId)
  if (!db || typeof row?.request_key !== 'string' || row.request_key === nextKey) {
    return
  }
  const sourceId = `remote-task:${taskId}:${row.request_key}`
  if (botBudgetRemoteWorkEnded(db, sourceId)) {
    const throughIncarnation = Number(botBudgetRemoteWorkIncarnation(db, sourceId))
    const store = await runtime.openAgentSessionRecordStore()
    await store.botBudgets.endUnavailable({
      sourceId,
      now: observedAt,
      throughIncarnation
    })
  }
}

export function botBudgetRemoteWorkIncarnation(
  db: OrchestrationDb,
  sourceId: string
): string | undefined {
  const suffix = sourceId.slice('remote-task:'.length)
  const colon = suffix.indexOf(':')
  const row = db.db
    .prepare('SELECT request_key,send_attempt FROM remote_placements WHERE task_id=?')
    .get(suffix.slice(0, colon))
  return row && `remote-task:${suffix.slice(0, colon)}:${String(row.request_key)}` === sourceId
    ? String(row.send_attempt)
    : undefined
}

export function botBudgetDispatchWorkEnded(db: OrchestrationDb, dispatchId: string): boolean {
  const dispatch = db.getDispatchContextById(dispatchId)
  const worker = db.getWorkerDispatch(dispatchId)
  return Boolean(
    dispatch &&
    ((dispatch.termination_reason !== null && dispatch.termination_reason !== 'unknown') ||
      worker?.state === 'stopped')
  )
}
