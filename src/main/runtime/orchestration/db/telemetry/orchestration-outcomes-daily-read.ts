// Electron-free read-only daily outcome projections for the orchestration reader worker thread.
import type Database from '../../../../sqlite/sync-database'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import { AUTOMATION_RUN_FAILURE_COPY } from '../../../../../shared/automations/history/automation-run-failure-copy'
import { AUTOMATION_RUN_CANCELLED_ERROR } from '../../../../../shared/automations/history/automation-run'
import type * as S from '../../../../../shared/telemetry/schemas/telemetry-orchestration-outcome-event-schemas'
import * as M from '../../../../persistence/profile-state/automation-runs/profile-state-automation-runs-model'

const MAX = 1_000_000
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const isRecipient = (t: string) =>
  t === 'reply' || t.startsWith('session:') || t.startsWith('terminal:')
// oxfmt-ignore
const STAGES = ['worktree_creating', 'worktree_created', 'setup_start', 'setup_wait', 'terminal_create', 'terminal_creating', 'terminal_readying', 'agent_readiness', 'dispatch_input', 'turn_observation'] as const
type FailKey =
  | 'workers_failed_circuit_broken'
  | 'workers_failed_settled_report'
  | `workers_failed_${(typeof STAGES)[number]}`
const FAIL_KEYS = new Map<string, FailKey>([
  ['circuit_broken', 'workers_failed_circuit_broken'],
  ['settled', 'workers_failed_settled_report'],
  ...STAGES.map((s): [string, FailKey] => [s, `workers_failed_${s}`])
])
// oxfmt-ignore
const SKIPS = ['skipped_precheck', 'skipped_missed', 'skipped_unavailable', 'skipped_needs_interactive_auth'] as const
const SKIP_KEYS = new Map<string, (typeof SKIPS)[number]>(SKIPS.map((s) => [s, s]))
const OPEN = new Set(['pending', 'dispatching', 'dispatched'])
// oxfmt-ignore
const TERMINAL = new Map<string, 'workers_succeeded' | 'workers_stopped' | 'workers_abandoned'>([['succeeded', 'workers_succeeded'], ['stopped', 'workers_stopped'], ['abandoned', 'workers_abandoned']])
const FAILURE_CODE_KEYS = new Map<string, S.AutomationFailureCodeField>(
  Object.keys(AUTOMATION_RUN_FAILURE_COPY)
    .filter((k) => k !== 'runCancelled')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys come from AUTOMATION_RUN_FAILURE_COPY minus runCancelled.
    .map((k) => [k, `failed_code_${k}` as S.AutomationFailureCodeField])
)
// oxfmt-ignore
const ORCH_KEYS = ['mail_eligible', 'mail_unread', 'mail_chat_held', 'mail_enter_pending', 'mail_offered_unread', 'mail_never_offered', 'mail_closed', 'questions_eligible', 'questions_taken', 'questions_unread_without_taker', 'workers_succeeded', 'workers_failed', 'workers_stopped', 'workers_abandoned', 'workers_failed_circuit_broken', 'workers_failed_settled_report', ...STAGES.map((s) => `workers_failed_${s}`)] as const
// oxfmt-ignore
const AUTO_KEYS = ['chat_completed', 'chat_failed', 'chat_cancelled', 'chat_open', 'terminal_completed', 'terminal_failed', 'terminal_cancelled', 'terminal_open', 'prelaunch_completed', 'prelaunch_failed', 'prelaunch_cancelled', 'prelaunch_open', ...SKIPS, 'failed_missing_code', 'failed_unrecognized_code'] as const
const zero = <T>(usageDay: string, keys: readonly string[]) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys match target schema.
  ({ usage_day: usageDay, ...Object.fromEntries(keys.map((k) => [k, 0])) }) as T
const clamp = <T extends Record<string, unknown>>(obj: T): T =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preserves keys and value types while capping numbers at MAX.
  Object.fromEntries(
    Object.entries(obj).map(([k, v]) => [k, typeof v === 'number' && v > MAX ? MAX : v])
  ) as T

type Bounds = { s: number; e: number; c: number }
function countMessages(db: Database.Database, p: S.OrchestrationOutcomesDailyProps, b: Bounds) {
  const takersSql = [
    "SELECT taken_by FROM bot_requests WHERE purpose = 'question' AND message_id = ?",
    'SELECT taken_by FROM question_threads WHERE message_id = ?',
    'SELECT taken_by FROM remote_owned_questions WHERE message_id = ?'
  ].map((sql) => db.prepare(sql))
  const stmt = db.prepare(
    `SELECT m.id, m.type, m.delivery_contract, m.read, m.delivered_at, m.pointer_enter_pending AS pend,
       julianday(m.created_at) AS jd, EXISTS (SELECT 1 FROM structured_mail_sends s WHERE s.message_id = m.id) AS res
     FROM messages m ORDER BY m.sequence DESC`
  )
  for (const r of stmt.iterate()) {
    if (typeof r.jd === 'number' && r.jd < b.s) {
      break
    }
    const skip =
      typeof r.jd !== 'number' ||
      r.jd >= b.e ||
      r.jd > b.c ||
      r.delivery_contract !== 'current_delivery' ||
      r.type === 'heartbeat'
    if (skip) {
      continue
    }
    p.mail_eligible++
    const unread = r.read === 0
    p.mail_unread += unread ? 1 : 0
    const bucket =
      r.res === 1
        ? 'mail_chat_held'
        : !unread
          ? 'mail_closed'
          : typeof r.pend === 'number' && r.pend > 0
            ? 'mail_enter_pending'
            : r.delivered_at !== null
              ? 'mail_offered_unread'
              : 'mail_never_offered'
    p[bucket]++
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
}

function countWorkers(
  db: Database.Database,
  p: S.OrchestrationOutcomesDailyProps,
  b: Bounds,
  win32: boolean
) {
  const done = db
    .prepare(
      `SELECT w.state, CASE WHEN d.status = 'circuit_broken' THEN 'circuit_broken' ELSE w.stage END AS fk
       FROM dispatch_contexts d JOIN worker_dispatches w ON w.dispatch_id = d.id
       WHERE d.status NOT IN ('pending', 'dispatched') AND julianday(d.completed_at) >= ? AND julianday(d.completed_at) < ?
         AND NOT (w.stage = 'settled' AND d.capability_revoked_at IS NOT NULL AND julianday(d.capability_revoked_at) < ?)`
    )
    .all(b.s, b.e, b.s)
  for (const r of done) {
    const tk = typeof r.state === 'string' ? TERMINAL.get(r.state) : undefined
    if (tk) {
      p[tk]++
    } else if (r.state === 'failed') {
      p.workers_failed++
      const fk = typeof r.fk === 'string' ? FAIL_KEYS.get(r.fk) : undefined
      if (fk) {
        p[fk]++
      }
    }
  }
  if (!win32) {
    return
  }
  p.win32_claude_terminal_workers = 0
  p.win32_claude_terminal_brief_fetched = 0
  p.win32_claude_terminal_readiness_or_input_failed = 0
  const stmt = db.prepare(
    `SELECT julianday(d.created_at) AS jd, d.brief_fetched_at AS fetched,
       COALESCE(NULLIF(w.agent_terminal_handle, ''), NULLIF(d.assignee_handle, '')) AS handle,
       (d.assignee_orca_session_id IS NULL AND json_valid(w.start_options) AND COALESCE(
         NULLIF(trim(json_extract(w.start_options, '$.agent')), ''),
         NULLIF(trim(json_extract(w.start_options, '$.launch.requested.agent')), '')
       ) = 'claude') AS claude,
       (w.state = 'failed' AND w.stage IN ('agent_readiness', 'dispatch_input')) AS ri_failed
     FROM worker_dispatches w JOIN dispatch_contexts d ON d.id = w.dispatch_id ORDER BY w.rowid DESC`
  )
  for (const r of stmt.iterate()) {
    if (typeof r.jd === 'number' && r.jd < b.s) {
      break
    }
    if (
      typeof r.jd === 'number' &&
      r.jd < b.e &&
      r.jd <= b.c &&
      r.claude === 1 &&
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

export function readOrchestrationDailyOutcomes(
  { db }: OrchestrationDbConnection,
  args: {
    usageDay: string
    windowStartIso: string
    windowEndIso: string
    ageCutoffIso: string
    includeWin32Claude: boolean
  }
) {
  const raw = db
    .prepare('SELECT julianday(?) AS s, julianday(?) AS e, julianday(?) AS c')
    .get(args.windowStartIso, args.windowEndIso, args.ageCutoffIso)
  const b: Bounds = { s: Number(raw?.s), e: Number(raw?.e), c: Number(raw?.c) }
  const p = zero<S.OrchestrationOutcomesDailyProps>(args.usageDay, ORCH_KEYS)
  countMessages(db, p, b)
  countWorkers(db, p, b, args.includeWin32Claude)
  const empty =
    p.mail_eligible +
      p.workers_succeeded +
      p.workers_failed +
      p.workers_stopped +
      p.workers_abandoned +
      (p.win32_claude_terminal_workers ?? 0) ===
    0
  return { empty, payload: clamp(p) }
}

export function readAutomationRunsDailyOutcomes(
  db: Database.Database,
  args: { usageDay: string; windowStartMs: number; windowEndMs: number }
): { empty: boolean; payload: S.AutomationRunsDailyProps } {
  const p = zero<S.AutomationRunsDailyProps>(args.usageDay, AUTO_KEYS)
  try {
    const meta = db
      .prepare(
        `SELECT presence FROM ${M.PROFILE_STATE_AUTOMATION_RUNS_META_TABLE} WHERE domain = ?`
      )
      .get(M.AUTOMATION_RUNS_DOMAIN)
    if (meta?.presence !== M.AUTOMATION_RUNS_ARRAY) {
      return { empty: true, payload: p }
    }
  } catch {
    return { empty: true, payload: p }
  }
  const rows = db
    .prepare(
      `SELECT json_extract(payload, '$.status') AS status, json_extract(payload, '$.error') AS error,
         json_extract(payload, '$.errorCode') AS error_code,
         CASE WHEN NULLIF(json_extract(payload, '$.chatSessionId'), '') IS NOT NULL THEN 'chat'
           WHEN NULLIF(json_extract(payload, '$.terminalSessionId'), '') IS NOT NULL
             OR NULLIF(json_extract(payload, '$.terminalPaneKey'), '') IS NOT NULL
             OR NULLIF(json_extract(payload, '$.terminalPtyId'), '') IS NOT NULL THEN 'terminal'
           WHEN json_type(payload, '$.launchedAt') IN ('integer', 'real') THEN
             CASE WHEN json_extract(payload, '$.sessionKind') = 'chat' THEN 'chat' ELSE 'terminal' END
           ELSE 'prelaunch' END AS surface
       FROM ${M.PROFILE_STATE_AUTOMATION_RUNS_TABLE}
       WHERE json_valid(payload) AND json_extract(payload, '$.createdAt') >= ? AND json_extract(payload, '$.createdAt') < ?`
    )
    .all(args.windowStartMs, args.windowEndMs)
  let total = 0
  for (const r of rows) {
    if (typeof r.status !== 'string') {
      continue
    }
    const s = r.surface === 'chat' || r.surface === 'terminal' ? r.surface : 'prelaunch'
    if (r.status === 'completed') {
      p[`${s}_completed`]++
    } else if (r.status === 'dispatch_failed') {
      if (r.error_code === 'runCancelled' || r.error === AUTOMATION_RUN_CANCELLED_ERROR) {
        p[`${s}_cancelled`]++
      } else {
        p[`${s}_failed`]++
        const f = !nonEmpty(r.error_code)
          ? 'failed_missing_code'
          : (FAILURE_CODE_KEYS.get(r.error_code) ?? 'failed_unrecognized_code')
        p[f] = (p[f] ?? 0) + 1
      }
    } else {
      const sk = SKIP_KEYS.get(r.status)
      if (sk) {
        p[sk]++
      } else if (OPEN.has(r.status)) {
        p[`${s}_open`]++
      } else {
        continue
      }
    }
    total++
  }
  return { empty: total === 0, payload: clamp(p) }
}
