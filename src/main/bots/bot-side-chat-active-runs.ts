// Reads active vs finished Runs bound to a bot side chat and unbinds finished ones cleanly.
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { Automation } from '../../shared/automations/automation-definition'
import { BOT_ADDRESS_PREFIX, botAddressArgument } from '../../shared/bot-roster'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { scopedCrewChange } from '../runtime/orchestration/crew/crew-changes'
import { BOT_SIDE_CHAT_NOTICE_SENDER } from '../runtime/orchestration/db/messages/message-orca-provenance'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'

export type SideChatRuns = {
  runIds: string[]
  finished: string[]
  workers: { id: string; title: string | null }[]
}

export type SideChatOpenQuestion = { id: string; to: string; subject: string | null }

/** The work a handover notice names, as its payload lists it. */
export type SideChatNoticeWork = {
  runIds: readonly string[]
  dispatchIds: readonly string[]
  itemNumbers: readonly number[]
  automationIds: readonly string[]
  questionMessageIds: readonly string[]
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

const OPEN_QUESTION_SQL = `SELECT br.message_id AS id, br.to_bot_id AS toBotId, m.subject AS subject,
    CASE WHEN json_valid(br.record) THEN json_extract(br.record, '$.toBotName') END AS toBotName
  FROM open_bot_requests obr
  JOIN bot_requests br ON br.message_id = obr.message_id
  JOIN messages m ON m.id = obr.message_id
  WHERE obr.from_handle ${J}
  ORDER BY m.sequence`

/** Open peer questions/handoffs sent from the chat's own address; Run-sent ones follow the Run. */
export function readSideChatOpenQuestions(
  db: OrchestrationDb | null,
  fromIds: readonly OrcaSessionId[]
): SideChatOpenQuestion[] {
  if (!db) {
    return []
  }
  const handles = fromIds.map((id) => formatOrcaSessionAddress(id))
  return db.db
    .prepare(OPEN_QUESTION_SQL)
    .all(JSON.stringify(handles))
    .flatMap((row) => {
      const id = strCol(row, 'id')
      const toBotId = strCol(row, 'toBotId')
      if (!id || !toBotId) {
        return []
      }
      const name = strCol(row, 'toBotName')
      const to = name ? botAddressArgument(name) : `${BOT_ADDRESS_PREFIX}${toBotId}`
      return [{ id, to, subject: clipTitle(strCol(row, 'subject')) }]
    })
}

const fmtQuestion = (q: SideChatOpenQuestion) =>
  q.subject ? `to ${q.to} "${q.subject}"` : `to ${q.to}`

/** Handover notice line; answers still go to the asking address, so a closed chat keeps its own. */
export const sideChatQuestionsLine = (questions: readonly SideChatOpenQuestion[]) => {
  if (!questions.length) {
    return ''
  }
  // Newest, so a repeat notice names the question that caused it.
  const shown = questions.slice(-LIMIT)
  const extra = questions.length > shown.length ? ` (+${questions.length - shown.length} more)` : ''
  return `Open peer questions/handoffs: ${shown.map(fmtQuestion).join(', ')}${extra}. Answers addressed to the old chat stay there; ask again from here if still needed.`
}

const UNCOVERED_WORK_SQL = `SELECT path, atom FROM json_tree(?1) WHERE atom IS NOT NULL
  EXCEPT
  SELECT told.path, told.atom FROM messages m INDEXED BY idx_thread,
    json_tree(CASE WHEN json_valid(m.payload) THEN m.payload ELSE '{}' END) told
  WHERE m.thread_id = ?2 AND m.to_handle = ?3 AND m.from_handle = ?4 AND m.read = 0
  LIMIT 1`

/** Whether the unread notices on a thread already name all of this work, so another adds nothing. */
export const unreadNoticesCover = (
  db: OrchestrationDb,
  { threadId, to }: { threadId: string; to: string },
  work: SideChatNoticeWork
): boolean =>
  !db.db
    .prepare(UNCOVERED_WORK_SQL)
    .get(JSON.stringify(work), threadId, to, BOT_SIDE_CHAT_NOTICE_SENDER)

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
