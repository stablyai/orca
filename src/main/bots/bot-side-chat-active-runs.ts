// Reads active vs finished Runs bound to a bot side chat and unbinds finished ones cleanly.
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { Automation } from '../../shared/automations/automation-definition'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { scopedCrewChange } from '../runtime/orchestration/crew/crew-changes'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'

export type SideChatRuns = {
  runIds: string[]
  finished: string[]
  workers: { id: string; title: string | null }[]
}

const LIMIT = 10
const J = 'IN (SELECT value FROM json_each(?))'
const EMPTY_RUNS: SideChatRuns = { runIds: [], finished: [], workers: [] }

const ACTIVE_RUN_SQL = `SELECT 1 WHERE
  EXISTS (SELECT 1 FROM dispatch_contexts WHERE run_id = ?1 AND status IN ('pending', 'dispatched'))
  OR EXISTS (SELECT 1 FROM remote_dispatches WHERE run_id = ?1 AND status IN ('pending', 'dispatched') AND task_settled_here = 0)
  OR EXISTS (SELECT 1 FROM remote_run_links l JOIN remote_placements rp ON rp.conversation_id = l.conversation_id WHERE l.run_id = ?1 AND l.state = 'open' AND rp.state = 'reserved')
  OR EXISTS (SELECT 1 FROM tasks WHERE run_id = ?1 AND status IN ('pending', 'ready', 'dispatched', 'blocked'))
  OR EXISTS (SELECT 1 FROM decision_gates WHERE run_id = ?1 AND status = 'pending')
  OR EXISTS (SELECT 1 FROM messages WHERE to_handle = ?2 AND read = 0 AND delivery_contract = 'current_delivery')
  OR EXISTS (SELECT 1 FROM question_threads WHERE run_id = ?1 AND status = 'pending')
  OR EXISTS (SELECT 1 FROM remote_owned_questions WHERE run_id = ?1 AND ended IS NULL)
  OR EXISTS (SELECT 1 FROM open_bot_requests WHERE from_handle = ?2)`

const strCol = (row: unknown, key: string) => {
  const v = row && typeof row === 'object' ? Object.getOwnPropertyDescriptor(row, key)?.value : null
  return typeof v === 'string' ? v : null
}

export const clipTitle = (s: string | null | undefined, max = 80) => {
  const t = s?.replace(/\s+/g, ' ').trim()
  return !t ? null : t.length > max ? `${sliceAtCodeUnitLimit(t, max - 1)}…` : t
}

export function unbindFinishedRuns(
  db: OrchestrationDb,
  ids: readonly string[],
  from: readonly OrcaSessionId[]
): void {
  if (!ids.length || !from.length) {
    return
  }
  const sql = `UPDATE runs SET coordinator_handle = NULL, coordinator_pane_key = NULL, coordinator_orca_session_id = NULL, coordinator_orca_session_id_generation = NULL, consumer_generation = consumer_generation + 1, updated_at = datetime('now') WHERE id ${J} AND coordinator_orca_session_id ${J} RETURNING id`
  let changed: string[] = []
  db.db.exec('BEGIN IMMEDIATE')
  try {
    changed = db.db
      .prepare(sql)
      .all(JSON.stringify(ids), JSON.stringify(from))
      .flatMap((row) => {
        const id = strCol(row, 'id')
        void (id && db.fenceUnacknowledgedMailboxDeliveries(`run:${id}`))
        return id ? [`run:${id}`] : []
      })
    db.db.exec('COMMIT')
  } catch (e) {
    db.db.exec('ROLLBACK')
    throw e
  }
  if (changed.length) {
    db.crewChanges.notify(
      scopedCrewChange(['topology'], { parties: new Set([...changed, ...from]) })
    )
  }
}

export function sideChatBoundAutomations(
  automations: readonly Automation[],
  botId: string,
  matchIds: ReadonlySet<string>
): Automation[] {
  return automations.filter(
    (a) =>
      a.bot?.botId === botId && a.bot.runsIn === 'chat' && matchIds.has(a.bot.chat?.sessionId ?? '')
  )
}

const DIRECT_CHAT_DEBT_SQL = `SELECT 1 WHERE
  EXISTS (SELECT 1 FROM messages WHERE to_handle = ?1 AND read = 0)
  OR EXISTS (SELECT 1 FROM open_bot_requests WHERE from_handle = ?1)`

export function sideChatOwesNoRunsOrAutomations(
  db: OrchestrationDb | null,
  automations: readonly Automation[],
  botId: string,
  fromIds: readonly OrcaSessionId[],
  matchIds: ReadonlySet<string>
): boolean {
  if (db) {
    const directStmt = db.db.prepare(DIRECT_CHAT_DEBT_SQL)
    for (const id of fromIds) {
      if (directStmt.get(formatOrcaSessionAddress(id))) {
        return false
      }
    }
  }
  return (
    readSideChatRuns(db, fromIds, false).runIds.length === 0 &&
    !sideChatBoundAutomations(automations, botId, matchIds).some((a) => a.enabled)
  )
}

/** Active Runs a closed side chat still coordinates: a handover it owes Home Chat. */
export function sideChatOwesRunHandover(db: OrchestrationDb | null, sessionId: string): boolean {
  return (
    isOrcaSessionId(sessionId) &&
    readSideChatRuns(db, [...new Set([canonicalOrcaSessionId(sessionId), sessionId])], false).runIds
      .length > 0
  )
}

export function readSideChatRuns(
  db: OrchestrationDb | null,
  from: readonly OrcaSessionId[],
  includeWorkers = true
): SideChatRuns {
  if (!db) {
    return EMPTY_RUNS
  }
  const bound = [
    ...new Set(
      from.flatMap((orcaSessionId) =>
        db
          .runsBoundToCoordinator({ orcaSessionId, paneKey: null, terminalHandle: null })
          .map((r) => r.id)
      )
    )
  ]
  if (!bound.length) {
    return EMPTY_RUNS
  }
  const stmt = db.db.prepare(ACTIVE_RUN_SQL)
  const runIds: string[] = []
  const finished: string[] = []
  for (const id of bound) {
    if (stmt.get(id, `run:${id}`)) {
      runIds.push(id)
    } else {
      finished.push(id)
    }
  }
  if (!includeWorkers || !runIds.length) {
    return { runIds, finished, workers: [] }
  }
  const t = `COALESCE(NULLIF(TRIM(t.display_name), ''), NULLIF(TRIM(t.task_title), ''))`
  const wSql = `SELECT d.id AS id, ${t} AS title FROM dispatch_contexts d LEFT JOIN tasks t ON t.id = d.task_id AND t.run_id = d.run_id WHERE d.run_id ${J} AND d.status IN ('pending', 'dispatched') UNION ALL SELECT rd.dispatch_id AS id, ${t} AS title FROM remote_dispatches rd LEFT JOIN tasks t ON t.id = rd.task_id AND t.run_id = rd.run_id WHERE rd.run_id ${J} AND rd.status IN ('pending', 'dispatched') AND rd.task_settled_here = 0 LIMIT ?`
  const aj = JSON.stringify(runIds)
  const workers = db.db
    .prepare(wSql)
    .all(aj, aj, LIMIT)
    .flatMap((row) =>
      strCol(row, 'id') ? [{ id: strCol(row, 'id')!, title: clipTitle(strCol(row, 'title')) }] : []
    )
  return { runIds, finished, workers }
}
