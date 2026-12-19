import type { OrchestrationDb } from '../db/orchestration-db'
import { getRemoteDispatch } from '../db/remote-owned/remote-dispatch-records'
import { getRemotePlacement } from '../db/remote-owned/remote-placement-hold'

/**
 * The coordinator's own record of each login it handed a paired server: which conversation, which
 * account, and (after a switch) which Dispatch. A worker's report is believed only where it matches.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS worker_account_handouts (
  grant_id         TEXT PRIMARY KEY,
  conversation_id  TEXT NOT NULL,
  account_id       TEXT NOT NULL,
  dispatch_id      TEXT,
  created_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_worker_account_handouts_dispatch
  ON worker_account_handouts(dispatch_id, created_at);
`

export type WorkerAccountHandout = {
  grant_id: string
  conversation_id: string
  account_id: string
  dispatch_id: string | null
  created_at: number
}

const ready = new WeakSet<OrchestrationDb>()

function table(db: OrchestrationDb): OrchestrationDb {
  if (!ready.has(db)) {
    db.db.exec(SCHEMA)
    ready.add(db)
  }
  return db
}

export function recordWorkerAccountHandout(
  db: OrchestrationDb,
  handout: Omit<WorkerAccountHandout, 'created_at'>,
  now: number = Date.now()
): void {
  table(db)
    .db.prepare(
      `INSERT OR IGNORE INTO worker_account_handouts
         (grant_id, conversation_id, account_id, dispatch_id, created_at) VALUES (?, ?, ?, ?, ?)`
    )
    .run(handout.grant_id, handout.conversation_id, handout.account_id, handout.dispatch_id, now)
}

/** Every grant this Orca ever gave `dispatchId`: the one its start put and each switch's since. */
export function allWorkerAccountHandoutGrantIds(
  db: OrchestrationDb,
  conversationId: string,
  dispatchId: string,
  startGrantIds: (requestKey: string) => readonly string[]
): string[] {
  const dispatch = getRemoteDispatch(db, dispatchId)
  if (dispatch?.conversation_id !== conversationId) {
    return []
  }
  table(db)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly this column.
  const switched = db.db
    .prepare(
      'SELECT grant_id FROM worker_account_handouts WHERE dispatch_id = ? AND conversation_id = ?'
    )
    .all(dispatchId, conversationId) as { grant_id: string }[]
  const placement = getRemotePlacement(db, dispatch.task_id)
  const start = placement?.dispatch_id === dispatchId ? startGrantIds(placement.request_key) : []
  return [...new Set([...start, ...switched.map((row) => row.grant_id)])]
}
