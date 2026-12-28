import {
  botBudgetRemoteSourceId,
  readBotBudgetRemoteSource
} from '../../shared/bots/bot-budget-remote-source'
import type { OrcaRuntimeService } from './orca-runtime'
import type { OrchestrationDb } from './orchestration/db/orchestration-db'

export function installBotBudgetActiveWorkIndexes(db: OrchestrationDb['db']): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_budget_remote_attempts (
      source_id TEXT PRIMARY KEY, dispatch_id TEXT NOT NULL, send_attempt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_worker_terminal_budget_active
      ON worker_terminal_resources(owner_dispatch_id) WHERE release_state <> 'released';
    CREATE INDEX IF NOT EXISTS idx_remote_placement_budget_reserved
      ON remote_placements(task_id) WHERE state='reserved' AND never_sent_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_remote_placement_budget_unknown
      ON remote_placements(task_id) WHERE state='accepted' AND dispatch_id IS NULL AND never_sent_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_remote_placement_budget_dispatch
      ON remote_placements(dispatch_id) WHERE state='accepted' AND never_sent_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_remote_dispatch_budget_unproven
      ON remote_dispatches(dispatch_id) WHERE worker_state IS NULL OR worker_state <> 'stopped';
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
  conversationId: string
  taskId: string
  requestKey: string
  sendAttempt: number
  creatorSessionId: string | null
  creatorHandle: string | null
  creatorPaneKey: string | null
}

export function activeBotBudgetRemoteWork(db: OrchestrationDb): BotBudgetRemoteWork[] {
  const columns =
    'p.conversation_id,p.task_id,p.request_key,p.send_attempt,p.creator_orca_session_id,p.creator_handle,p.creator_pane_key'
  return db.db
    .prepare(`
    SELECT ${columns} FROM remote_placements p INDEXED BY idx_remote_placement_budget_reserved
      WHERE p.state='reserved' AND p.never_sent_at IS NULL
    UNION ALL SELECT ${columns} FROM remote_dispatches r INDEXED BY idx_remote_dispatch_budget_unproven
      CROSS JOIN remote_placements p INDEXED BY idx_remote_placement_budget_dispatch ON p.dispatch_id=r.dispatch_id
      WHERE p.state='accepted' AND p.never_sent_at IS NULL
        AND (r.worker_state IS NULL OR r.worker_state <> 'stopped')
    UNION ALL SELECT ${columns} FROM remote_placements p INDEXED BY idx_remote_placement_budget_unknown
      WHERE p.state='accepted' AND p.dispatch_id IS NULL AND p.never_sent_at IS NULL
  `)
    .all()
    .flatMap((row) =>
      typeof row.conversation_id === 'string' &&
      typeof row.task_id === 'string' &&
      typeof row.request_key === 'string'
        ? [
            {
              conversationId: row.conversation_id,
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
  const row = readBotBudgetRemoteAttempt(db, sourceId)
  return Boolean(row && (row.never_sent_at !== null || row.worker_state === 'stopped'))
}

export function botBudgetRemoteAttemptCurrent(
  db: OrchestrationDb,
  taskId: string,
  requestKey: string,
  conversationId: string
): boolean {
  return Boolean(
    db.db
      .prepare(
        'SELECT 1 FROM remote_placements WHERE task_id=? AND request_key=? AND conversation_id=?'
      )
      .get(taskId, requestKey, conversationId)
  )
}

export async function settlePriorBotBudgetRemoteAttempt(
  runtime: OrcaRuntimeService,
  taskId: string,
  nextKey: string,
  nextConversationId: string
): Promise<void> {
  const observedAt = Date.now()
  const db = runtime.getExistingOrchestrationDbForReceipts()
  const sourceId = db
    ? retainBotBudgetRemoteAttempt(db, taskId, nextKey, nextConversationId)
    : undefined
  if (!db || !sourceId) {
    return
  }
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

export function retainBotBudgetRemoteAttempt(
  db: OrchestrationDb,
  taskId: string,
  nextKey: string,
  nextConversationId: string
): string | undefined {
  const row = db.db
    .prepare(
      'SELECT conversation_id,request_key,dispatch_id,send_attempt FROM remote_placements WHERE task_id=?'
    )
    .get(taskId)
  if (
    typeof row?.request_key !== 'string' ||
    typeof row.conversation_id !== 'string' ||
    (row.request_key === nextKey && row.conversation_id === nextConversationId)
  ) {
    return
  }
  const sourceId = botBudgetRemoteSourceId({
    taskId,
    requestKey: row.request_key,
    conversationId: row.conversation_id
  })
  if (typeof row.dispatch_id === 'string') {
    db.db
      .prepare(`INSERT INTO bot_budget_remote_attempts(source_id,dispatch_id,send_attempt) VALUES(?,?,?)
      ON CONFLICT(source_id) DO UPDATE SET send_attempt=MAX(send_attempt,excluded.send_attempt)
      WHERE dispatch_id=excluded.dispatch_id`)
      .run(sourceId, row.dispatch_id, Number(row.send_attempt))
  }
  return sourceId
}

export function botBudgetRemoteWorkIncarnation(
  db: OrchestrationDb,
  sourceId: string
): string | undefined {
  const row = readBotBudgetRemoteAttempt(db, sourceId)
  return row ? String(row.send_attempt) : undefined
}

export function botBudgetDispatchWorkEnded(db: OrchestrationDb, dispatchId: string): boolean {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  return Boolean(
    dispatch &&
    ((dispatch.termination_reason !== null && dispatch.termination_reason !== 'unknown') ||
      worker?.state === 'stopped')
  )
}

function readBotBudgetRemoteAttempt(db: OrchestrationDb, sourceId: string) {
  const source = readBotBudgetRemoteSource(sourceId)
  if (!source) {
    return undefined
  }
  return db.db
    .prepare(`SELECT p.send_attempt,p.never_sent_at,r.worker_state
    FROM remote_placements p LEFT JOIN remote_dispatches r ON p.state='accepted' AND r.dispatch_id=p.dispatch_id
    WHERE p.task_id=? AND p.request_key=? AND p.conversation_id=?
    UNION ALL SELECT retained.send_attempt,NULL AS never_sent_at,r.worker_state
    FROM bot_budget_remote_attempts retained LEFT JOIN remote_dispatches r
      ON r.dispatch_id=retained.dispatch_id AND r.conversation_id=?
    WHERE retained.source_id=? AND NOT EXISTS(SELECT 1 FROM remote_placements p WHERE p.task_id=? AND p.request_key=? AND p.conversation_id=?)
    LIMIT 1`)
    .get(
      source.taskId,
      source.requestKey,
      source.conversationId,
      source.conversationId,
      sourceId,
      source.taskId,
      source.requestKey,
      source.conversationId
    )
}
