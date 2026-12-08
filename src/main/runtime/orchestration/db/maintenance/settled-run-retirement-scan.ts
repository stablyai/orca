import type { OrchestrationDb } from '../orchestration-db'
import {
  RETIRED_DELIVERY_BLOCKER_SQL,
  RETIRED_DISPATCH_BLOCKER_SQL,
  RETIRED_MESSAGE_BLOCKER_SQL,
  RETIRED_RUN_SHELL_SQL,
  RETIRED_RUN_SQL,
  RETIRED_TASK_BLOCKER_SQL,
  RETENTION_AGE
} from './settled-run-retention'
import { isRetiringRunWritten } from './run-retirement-write-watch'

const DISPATCH_IDS = 'SELECT id FROM dispatch_contexts WHERE run_id = ?1'

// A re-minted terminal keeps its pane, so every pane the Run's coordinators used counts too.
// A worker terminal still open, such as one handed to the user, keeps its Run as well.
const RUN_HEADER_PARTIES = `SELECT 'handle' AS kind, 'run:' || ?1 AS party
  UNION SELECT 'handle', coordinator_handle FROM runs WHERE id = ?1
  UNION SELECT 'handle', terminal_handle FROM run_coordinator_handles WHERE run_id = ?1
  UNION SELECT 'pane', coordinator_pane_key FROM runs WHERE id = ?1`

const RUN_PARTIES_SQL = `${RUN_HEADER_PARTIES}
  UNION SELECT 'handle', to_handle FROM messages
    WHERE run_id = ?1 AND read = 0 AND delivery_contract = 'current_delivery'
  UNION SELECT 'pane', creator_pane_key FROM dispatch_contexts WHERE run_id = ?1
  UNION SELECT 'pane', created_by_pane_key FROM tasks WHERE run_id = ?1
  UNION SELECT 'handle', terminal_handle FROM worker_terminal_resources
    WHERE owner_dispatch_id IN (${DISPATCH_IDS})
  UNION SELECT 'pane', pane_key FROM worker_terminal_resources
    WHERE owner_dispatch_id IN (${DISPATCH_IDS})
  UNION SELECT 'pane', sender_pane_key FROM messages
    WHERE run_id = ?1 AND from_handle IN (
      SELECT terminal_handle FROM run_coordinator_handles WHERE run_id = ?1)`

const TASK_RETIREMENT_PAGE = `SELECT t.status, t.rowid AS cursor, t.created_by_pane_key,
    (${RETIRED_TASK_BLOCKER_SQL}) AS blocked
  FROM tasks t
  WHERE t.run_id = ?2 AND (t.status, t.rowid) > (?3, ?4)
  ORDER BY t.status, t.rowid
  LIMIT ?5`

const DISPATCH_RETIREMENT_PAGE = `SELECT d.rowid AS cursor, d.id, d.creator_pane_key,
    res.terminal_handle AS worker_terminal_handle,
    res.pane_key AS worker_pane_key,
    (${RETIRED_DISPATCH_BLOCKER_SQL}) AS blocked
  FROM dispatch_contexts d
  LEFT JOIN worker_terminal_resources res ON res.owner_dispatch_id = d.id
  WHERE d.run_id = ?2 AND d.rowid > ?3
  ORDER BY d.rowid
  LIMIT ?4`

const DELIVERY_RETIREMENT_PAGE = `SELECT v.created_at, v.rowid AS cursor,
    (${RETIRED_DELIVERY_BLOCKER_SQL}) AS blocked
  FROM deliveries v
  WHERE v.run_id = ?2 AND (v.created_at, v.rowid) > (?3, ?4)
  ORDER BY v.created_at, v.rowid
  LIMIT ?5`

// Reading every message of a Run with thousands of them takes over 100 ms, so the first read pages.
const MESSAGE_RETIREMENT_PAGE = `SELECT m.sequence, m.sender_pane_key,
    CASE WHEN m.read = 0 AND m.delivery_contract = 'current_delivery' THEN m.to_handle END AS unread_to_handle,
    m.from_handle IN (SELECT terminal_handle FROM run_coordinator_handles WHERE run_id = ?2) AS coordinator,
    (${RETIRED_MESSAGE_BLOCKER_SQL}) AS blocked
  FROM messages m
  WHERE m.run_id = ?2 AND m.sequence > ?3
  ORDER BY m.sequence
  LIMIT ?4`

const TASKS_PER_STEP = 128
const DISPATCHES_PER_STEP = 64
const DELIVERIES_PER_STEP = 128
const MESSAGES_PER_STEP = 128

function partyKeys(rows: Record<string, unknown>[]): string[] {
  return rows.flatMap((row) =>
    row.party === null ? [] : [`${String(row.kind)}:${String(row.party)}`]
  )
}

export function runParties({ db }: OrchestrationDb, runId: string): string[] {
  return partyKeys(db.prepare(RUN_PARTIES_SQL).all(runId))
}

export function isRunShellRetired(db: OrchestrationDb['db'], runId: string): boolean {
  return Boolean(
    db
      .prepare(`SELECT 1 FROM runs r WHERE r.id = ?2 AND ${RETIRED_RUN_SHELL_SQL}`)
      .get(RETENTION_AGE, runId)
  )
}

export function isRetiredRun(db: OrchestrationDb['db'], runId: string): boolean {
  return Boolean(
    db
      .prepare(`SELECT 1 FROM runs r WHERE r.id = ?2 AND ${RETIRED_RUN_SQL}`)
      .get(RETENTION_AGE, runId)
  )
}

/**
 * Verifies the large child tables of a candidate Run and collects its parties in bounded pages.
 * Returns null if any row blocks retirement or a concurrent write dirties the watched Run.
 */
export function* scanRetiredRunParties(
  orchestrationDb: OrchestrationDb,
  runId: string,
  isHeldDispatch?: (dispatchId: string) => boolean
): Generator<void, Set<string> | null> {
  const { db } = orchestrationDb
  const parties = new Set(partyKeys(db.prepare(RUN_HEADER_PARTIES).all(runId)))

  for (let afterStatus = '', afterRowid = 0; ;) {
    yield
    if (isRetiringRunWritten(orchestrationDb)) {
      return null
    }
    const page = db
      .prepare(TASK_RETIREMENT_PAGE)
      .all(RETENTION_AGE, runId, afterStatus, afterRowid, TASKS_PER_STEP)
    for (const row of page) {
      if (row.blocked) {
        return null
      }
      if (row.created_by_pane_key !== null) {
        parties.add(`pane:${String(row.created_by_pane_key)}`)
      }
    }
    if (page.length < TASKS_PER_STEP) {
      break
    }
    const last = page.at(-1)!
    afterStatus = String(last.status)
    afterRowid = Number(last.cursor)
  }

  for (let afterRowid = 0; ;) {
    yield
    if (isRetiringRunWritten(orchestrationDb)) {
      return null
    }
    const page = db
      .prepare(DISPATCH_RETIREMENT_PAGE)
      .all(RETENTION_AGE, runId, afterRowid, DISPATCHES_PER_STEP)
    for (const row of page) {
      if (row.blocked || isHeldDispatch?.(String(row.id))) {
        return null
      }
      if (row.creator_pane_key !== null) {
        parties.add(`pane:${String(row.creator_pane_key)}`)
      }
      if (row.worker_terminal_handle !== null) {
        parties.add(`handle:${String(row.worker_terminal_handle)}`)
      }
      if (row.worker_pane_key !== null) {
        parties.add(`pane:${String(row.worker_pane_key)}`)
      }
    }
    if (page.length < DISPATCHES_PER_STEP) {
      break
    }
    afterRowid = Number(page.at(-1)!.cursor)
  }

  for (let afterCreatedAt = '', afterRowid = 0; ;) {
    yield
    if (isRetiringRunWritten(orchestrationDb)) {
      return null
    }
    const page = db
      .prepare(DELIVERY_RETIREMENT_PAGE)
      .all(RETENTION_AGE, runId, afterCreatedAt, afterRowid, DELIVERIES_PER_STEP)
    for (const row of page) {
      if (row.blocked) {
        return null
      }
    }
    if (page.length < DELIVERIES_PER_STEP) {
      break
    }
    const last = page.at(-1)!
    afterCreatedAt = String(last.created_at)
    afterRowid = Number(last.cursor)
  }

  for (let after = 0; ;) {
    yield
    if (isRetiringRunWritten(orchestrationDb)) {
      return null
    }
    const page = db
      .prepare(MESSAGE_RETIREMENT_PAGE)
      .all(RETENTION_AGE, runId, after, MESSAGES_PER_STEP)
    for (const row of page) {
      if (row.blocked) {
        return null
      }
      if (row.unread_to_handle !== null) {
        parties.add(`handle:${String(row.unread_to_handle)}`)
      }
      if (row.coordinator && row.sender_pane_key !== null) {
        parties.add(`pane:${String(row.sender_pane_key)}`)
      }
    }
    if (page.length < MESSAGES_PER_STEP) {
      break
    }
    after = Number(page.at(-1)!.sequence)
  }

  return parties
}
