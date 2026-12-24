// Electron-free read-only daily outcome projections for the orchestration reader worker thread.
import type Database from '../../../../sqlite/sync-database'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import { AUTOMATION_RUN_FAILURE_COPY } from '../../../../../shared/automations/history/automation-run-failure-copy'
import { AUTOMATION_RUN_CANCELLED_ERROR } from '../../../../../shared/automations/history/automation-run'
import type * as S from '../../../../../shared/telemetry/schemas/telemetry-orchestration-outcome-event-schemas'
import * as M from '../../../../persistence/profile-state/automation-runs/profile-state-automation-runs-model'

type OrchPayload = Omit<S.OrchestrationOutcomesDailyProps, 'sample_rate'>
type AutoPayload = Omit<S.AutomationRunsDailyProps, 'sample_rate'>
const MAX = 1_000_000
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const isRecipient = (t: string) =>
  t === 'reply' || t.startsWith('session:') || t.startsWith('terminal:')
// oxfmt-ignore
const ORCH_KEYS = ['mail_eligible', 'mail_unread', 'mail_chat_held', 'mail_enter_pending', 'mail_offered_unread', 'mail_never_offered', 'mail_closed', 'questions_eligible', 'questions_taken', 'questions_unread_without_taker', 'workers_succeeded', 'workers_failed', 'workers_stopped', 'workers_abandoned', 'workers_failed_circuit_broken', 'workers_failed_settled_report', 'workers_failed_worktree_creating', 'workers_failed_worktree_created', 'workers_failed_setup_start', 'workers_failed_setup_wait', 'workers_failed_terminal_create', 'workers_failed_terminal_creating', 'workers_failed_terminal_readying', 'workers_failed_agent_readiness', 'workers_failed_dispatch_input', 'workers_failed_turn_observation'] as const
// oxfmt-ignore
const AUTO_KEYS = [...(['chat', 'terminal', 'prelaunch'] as const).flatMap((s) => (['completed', 'failed', 'cancelled', 'open'] as const).map((k) => `${s}_${k}`)), 'skipped_precheck', 'skipped_missed', 'skipped_unavailable', 'skipped_needs_interactive_auth', 'failed_missing_code', 'failed_unrecognized_code'] as const
const zero = <T>(usageDay: string, keys: readonly string[]) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys match target schema.
  ({ usage_day: usageDay, ...Object.fromEntries(keys.map((k) => [k, 0])) }) as T
function incOwn(obj: Record<string, unknown>, key: string): boolean {
  if (!Object.hasOwn(obj, key) || typeof obj[key] !== 'number') {
    return false
  }
  obj[key] += 1
  return true
}
function clamp<T extends Record<string, unknown>>(obj: T): T {
  const rec: Record<string, unknown> = obj
  for (const [k, v] of Object.entries(rec)) {
    if (typeof v === 'number' && v > MAX) {
      rec[k] = MAX
    }
  }
  return obj
}

export function readOrchestrationDailyOutcomes(
  { db }: OrchestrationDbConnection,
  args: {
    usageDay: string
    windowStartIso: string
    windowEndIso: string
    includeWin32Claude: boolean
  }
): { empty: boolean; payload: OrchPayload } {
  // End creation windows at 23:00 UTC so every row is >= 1h old after midnight regardless of prune timing.
  const raw = db
    .prepare("SELECT julianday(?) AS s, julianday(?) AS e, julianday(?, '-1 hour') AS ce")
    .get(args.windowStartIso, args.windowEndIso, args.windowEndIso)
  const [startJd, endJd, createdEndJd] = [Number(raw?.s), Number(raw?.e), Number(raw?.ce)]
  const p = zero<OrchPayload>(args.usageDay, ORCH_KEYS)
  const takersSql = [
    "SELECT taken_by FROM bot_requests WHERE purpose = 'question' AND message_id = ?",
    'SELECT taken_by FROM question_threads WHERE message_id = ?',
    'SELECT taken_by FROM remote_owned_questions WHERE message_id = ?'
  ].map((sql) => db.prepare(sql))
  const msgStmt = db.prepare(
    `SELECT m.id, m.type, m.delivery_contract, m.read, m.delivered_at, m.pointer_enter_pending AS pend, julianday(m.created_at) AS jd, EXISTS (SELECT 1 FROM structured_mail_sends s WHERE s.message_id = m.id) AS res FROM messages m WHERE julianday(m.created_at) < ? ORDER BY m.sequence DESC`
  )
  for (const r of msgStmt.iterate(createdEndJd)) {
    if (typeof r.jd === 'number' && r.jd < startJd) {
      break
    }
    if (r.delivery_contract !== 'current_delivery' || r.type === 'heartbeat') {
      continue
    }
    p.mail_eligible++
    const unread = r.read === 0
    p.mail_unread += unread ? 1 : 0
    // oxfmt-ignore
    p[r.res === 1 ? 'mail_chat_held' : !unread ? 'mail_closed' : typeof r.pend === 'number' && r.pend > 0 ? 'mail_enter_pending' : r.delivered_at !== null ? 'mail_offered_unread' : 'mail_never_offered']++
    if (r.type === 'question' && typeof r.id === 'string') {
      p.questions_eligible++
      const takers = new Set(takersSql.map((q) => q.get(r.id)?.taken_by).filter(nonEmpty))
      const taker = takers.size === 1 ? [...takers][0] : undefined
      if (r.res !== 1 && taker && isRecipient(taker)) {
        p.questions_taken++
      } else if (unread) {
        p.questions_unread_without_taker++
      }
    }
  }
  const done = db
    .prepare(
      `SELECT CASE WHEN w.state = 'failed' AND d.termination_reason = 'operator_close' THEN 'stopped' ELSE w.state END AS state, CASE WHEN d.status = 'circuit_broken' THEN 'circuit_broken' ELSE w.stage END AS fk FROM dispatch_contexts d JOIN worker_dispatches w ON w.dispatch_id = d.id WHERE d.status NOT IN ('pending', 'dispatched') AND julianday(d.completed_at) >= ? AND julianday(d.completed_at) < ? AND NOT (w.stage = 'settled' AND d.capability_revoked_at IS NOT NULL AND julianday(d.capability_revoked_at) < ?)`
    )
    .all(startJd, endJd, startJd)
  for (const r of done) {
    if (r.state === 'failed') {
      p.workers_failed++
      const stage =
        r.fk === 'settled'
          ? 'settled_report'
          : r.fk === 'worktree_create'
            ? 'worktree_creating'
            : r.fk
      if (typeof stage === 'string') {
        incOwn(p, `workers_failed_${stage}`)
      }
    } else if (typeof r.state === 'string') {
      incOwn(p, `workers_${r.state}`)
    }
  }
  if (args.includeWin32Claude) {
    p.win32_claude_terminal_workers = 0
    p.win32_claude_terminal_brief_fetched = 0
    p.win32_claude_terminal_readiness_or_input_failed = 0
    const winStmt = db.prepare(
      `SELECT julianday(d.created_at) AS jd, d.brief_fetched_at AS fetched, COALESCE(NULLIF(w.agent_terminal_handle, ''), NULLIF(d.assignee_handle, '')) AS handle, (d.assignee_orca_session_id IS NULL AND CASE WHEN json_valid(w.start_options) THEN COALESCE(NULLIF(trim(json_extract(w.start_options, '$.agent')), ''), NULLIF(trim(json_extract(w.start_options, '$.launch.requested.agent')), '')) END = 'claude') AS claude, (w.state = 'failed' AND d.termination_reason = 'operator_close') AS op_close, (w.state = 'failed' AND d.termination_reason IS NOT 'operator_close' AND w.stage IN ('agent_readiness', 'dispatch_input')) AS ri_failed FROM worker_dispatches w JOIN dispatch_contexts d ON d.id = w.dispatch_id WHERE julianday(d.created_at) < ? ORDER BY w.rowid DESC`
    )
    for (const r of winStmt.iterate(createdEndJd)) {
      if (typeof r.jd === 'number' && r.jd < startJd) {
        break
      }
      if (
        r.claude === 1 &&
        !(r.op_close === 1 && !nonEmpty(r.fetched)) &&
        nonEmpty(r.handle) &&
        !isStructuredWorkerHandle(r.handle) &&
        !r.handle.startsWith('orca_session_id:')
      ) {
        p.win32_claude_terminal_workers++
        p.win32_claude_terminal_brief_fetched += nonEmpty(r.fetched) ? 1 : 0
        p.win32_claude_terminal_readiness_or_input_failed += r.ri_failed === 1 ? 1 : 0
      }
    }
  }
  // oxfmt-ignore
  const empty = p.mail_eligible + p.workers_succeeded + p.workers_failed + p.workers_stopped + p.workers_abandoned + (p.win32_claude_terminal_workers ?? 0) === 0
  return { empty, payload: clamp(p) }
}

export function readAutomationRunsDailyOutcomes(
  db: Database.Database,
  args: { usageDay: string; windowStartMs: number; windowEndMs: number }
): { empty: boolean; payload: AutoPayload } {
  const p = zero<AutoPayload>(args.usageDay, AUTO_KEYS)
  const meta = db
    .prepare(`SELECT presence FROM ${M.PROFILE_STATE_AUTOMATION_RUNS_META_TABLE} WHERE domain = ?`)
    .get(M.AUTOMATION_RUNS_DOMAIN)
  if (meta?.presence !== M.AUTOMATION_RUNS_ARRAY) {
    return { empty: true, payload: p }
  }
  const stmt = db.prepare(
    `SELECT CASE WHEN json_valid(payload) THEN json_extract(payload, '$.createdAt') END AS created_at, CASE WHEN json_valid(payload) THEN json_extract(payload, '$.status') END AS status, CASE WHEN json_valid(payload) THEN json_extract(payload, '$.errorCode') END AS error_code, CASE WHEN json_valid(payload) THEN (json_extract(payload, '$.errorCode') = 'runCancelled' OR json_extract(payload, '$.error') = ?) END AS cancelled, CASE WHEN json_valid(payload) THEN CASE WHEN NULLIF(json_extract(payload, '$.chatSessionId'), '') IS NOT NULL THEN 'chat' WHEN NULLIF(json_extract(payload, '$.terminalSessionId'), '') IS NOT NULL OR NULLIF(json_extract(payload, '$.terminalPaneKey'), '') IS NOT NULL OR NULLIF(json_extract(payload, '$.terminalPtyId'), '') IS NOT NULL THEN 'terminal' WHEN json_type(payload, '$.launchedAt') IN ('integer', 'real') THEN CASE WHEN json_extract(payload, '$.sessionKind') = 'chat' THEN 'chat' ELSE 'terminal' END ELSE 'prelaunch' END END AS surface FROM ${M.PROFILE_STATE_AUTOMATION_RUNS_TABLE} WHERE CASE WHEN json_valid(payload) THEN json_extract(payload, '$.createdAt') END < ? ORDER BY ordinal DESC`
  )
  let total = 0
  for (const r of stmt.iterate(AUTOMATION_RUN_CANCELLED_ERROR, args.windowEndMs)) {
    if (typeof r.created_at === 'number' && r.created_at < args.windowStartMs) {
      break
    }
    if (typeof r.status !== 'string') {
      continue
    }
    const s = r.surface === 'chat' || r.surface === 'terminal' ? r.surface : 'prelaunch'
    // oxfmt-ignore
    const key = r.status === 'completed' ? `${s}_completed` : r.status === 'dispatch_failed' ? `${s}_${r.cancelled === 1 ? 'cancelled' : 'failed'}` : r.status === 'pending' || r.status === 'dispatching' || r.status === 'dispatched' ? `${s}_open` : r.status.startsWith('skipped_') ? r.status : ''
    if (!key || !incOwn(p, key)) {
      continue
    }
    if (r.status === 'dispatch_failed' && r.cancelled !== 1) {
      const code = r.error_code
      if (!nonEmpty(code)) {
        p.failed_missing_code++
      } else if (code !== 'runCancelled' && Object.hasOwn(AUTOMATION_RUN_FAILURE_COPY, code)) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: code is a verified key of AUTOMATION_RUN_FAILURE_COPY minus runCancelled.
        const fk = `failed_code_${code}` as S.AutomationFailureCodeField
        p[fk] = (p[fk] ?? 0) + 1
      } else {
        p.failed_unrecognized_code++
      }
    }
    total++
  }
  return { empty: total === 0, payload: clamp(p) }
}
