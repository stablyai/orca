// Electron-free read-only daily outcome projections for the orchestration reader worker thread.
import type { OrchestrationDbConnection } from '../orchestration-db'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { readWorkerTerminalHostScope } from '#shared/orchestration/workers/worker-terminal-host-scope'
import { ORCHESTRATION_OUTCOMES_COUNT_KEYS } from '#shared/telemetry/orchestration-outcome-fields'
import type * as S from '#shared/telemetry/schemas/telemetry-orchestration-outcome-event-schemas'
import {
  nonEmpty,
  requireCompleteDay,
  readAutomationRunsDailyOutcomes,
  zeroOutcomePayload
} from './automation-runs-daily-read'

export { readAutomationRunsDailyOutcomes }

type OrchPayload = Omit<S.OrchestrationOutcomesDailyProps, 'sample_rate'>

const MAIL_SCAN_LIMIT = 20_000
const WIN32_WORKER_SCAN_LIMIT = 5_000

const isRecipient = (t: string) =>
  t === 'reply' || t.startsWith('session:') || t.startsWith('terminal:')

function isNativeLocalHostScope(hostScope: unknown): boolean {
  if (hostScope !== null && hostScope !== undefined && typeof hostScope !== 'string') {
    return false
  }
  const read = readWorkerTerminalHostScope(hostScope)
  return read.kind === 'absent' || (read.kind === 'local' && read.scope?.kind !== 'wsl')
}

function incOwn(obj: Record<string, unknown>, key: string): void {
  if (Object.hasOwn(obj, key) && typeof obj[key] === 'number') {
    obj[key] += 1
  }
}

export function readOrchestrationDailyOutcomes(
  { db }: OrchestrationDbConnection,
  args: { usageDay: string; includeWin32Claude: boolean }
): { empty: boolean; payload: OrchPayload } {
  // End creation windows at 23:00 UTC so every row is >= 1h old after midnight regardless of prune timing.
  const startJd = Number(db.prepare('SELECT julianday(?) AS start').get(args.usageDay)?.start)
  const endJd = startJd + 1
  const createdEndJd = endJd - 1 / 24
  const p = zeroOutcomePayload<OrchPayload>(args.usageDay, ORCHESTRATION_OUTCOMES_COUNT_KEYS)
  const takersSql = [
    "SELECT taken_by FROM bot_requests WHERE purpose = 'question' AND message_id = ?",
    'SELECT taken_by FROM question_threads WHERE message_id = ?',
    'SELECT taken_by FROM remote_owned_questions WHERE message_id = ?'
  ].map((sql) => db.prepare(sql))

  const msgStmt = db.prepare(`
    SELECT
      m.id, m.type, m.subject, m.delivery_contract,
      m.read, m.delivered_at, m.pointer_enter_pending AS pend, m.jd,
      EXISTS (
        SELECT 1
        FROM structured_mail_sends s
        WHERE s.message_id = m.id
      ) AS res
    FROM (
      SELECT
        id, type, subject, delivery_contract,
        read, delivered_at, pointer_enter_pending,
        julianday(created_at) AS jd
      FROM messages
      ORDER BY sequence DESC
      LIMIT ?
    ) m
    WHERE m.jd < ?
  `)
  let reachedOlderMail = false
  for (const r of msgStmt.iterate(MAIL_SCAN_LIMIT, createdEndJd)) {
    if (typeof r.jd === 'number' && r.jd < startJd) {
      reachedOlderMail = true
      break
    }
    if (r.delivery_contract !== 'current_delivery' || r.type === 'heartbeat') {
      continue
    }
    p.mail_eligible++
    const unread = r.read === 0
    p.mail_unread += unread ? 1 : 0
    if (r.res === 1) {
      p.mail_chat_held++
    } else if (unread) {
      const bucket =
        typeof r.pend === 'number' && r.pend > 0
          ? 'mail_enter_pending'
          : r.delivered_at !== null
            ? 'mail_offered_unread'
            : 'mail_never_offered'
      p[bucket]++
    }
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
    if (
      r.type === 'escalation' &&
      typeof r.id === 'string' &&
      r.id.startsWith('msg_rest_') &&
      r.subject === 'Worker ended its turn'
    ) {
      p.workers_turn_end_reported++
    }
  }
  if (!reachedOlderMail) {
    const boundary = db
      .prepare('SELECT 0 AS older FROM messages ORDER BY sequence DESC LIMIT 1 OFFSET ?')
      .get(MAIL_SCAN_LIMIT - 1)
    requireCompleteDay('mail', boundary)
  }

  const doneStmt = db.prepare(`
    SELECT
      CASE
        WHEN w.state = 'failed' AND d.termination_reason = 'operator_close' THEN 'stopped'
        ELSE w.state
      END AS state,
      CASE
        WHEN d.status = 'circuit_broken' THEN 'circuit_broken'
        WHEN w.stage = 'settled' THEN 'settled_report'
        WHEN w.stage = 'worktree_create' THEN 'worktree_creating'
        ELSE w.stage
      END AS fk
    FROM dispatch_contexts d
    JOIN worker_dispatches w ON w.dispatch_id = d.id
    WHERE d.status NOT IN ('pending', 'dispatched')
      AND julianday(d.completed_at) >= ?
      AND julianday(d.completed_at) < ?
      AND NOT (
        w.stage = 'settled'
        AND d.capability_revoked_at IS NOT NULL
        AND julianday(d.capability_revoked_at) < ?
      )
  `)
  for (const r of doneStmt.iterate(startJd, endJd, startJd)) {
    if (r.state === 'failed') {
      p.workers_failed++
      if (typeof r.fk === 'string') {
        incOwn(p, `workers_failed_${r.fk}`)
      }
    } else if (typeof r.state === 'string') {
      incOwn(p, `workers_${r.state}`)
    }
  }

  if (args.includeWin32Claude) {
    p.win32_claude_terminal_workers = 0
    p.win32_claude_terminal_brief_fetched = 0
    p.win32_claude_terminal_readiness_or_input_failed = 0
    const winStmt = db.prepare(`
      SELECT
        julianday(d.created_at) AS jd, d.brief_fetched_at AS fetched,
        d.host_scope AS host_scope,
        COALESCE(NULLIF(w.agent_terminal_handle, ''), NULLIF(d.assignee_handle, '')) AS handle,
        (
          d.assignee_orca_session_id IS NULL
          AND NOT EXISTS (
            SELECT 1
            FROM federated_dispatches f
            WHERE f.dispatch_id = w.dispatch_id
          )
          AND CASE
            WHEN json_valid(w.start_options) THEN COALESCE(
              NULLIF(trim(json_extract(w.start_options, '$.agent')), ''),
              NULLIF(trim(json_extract(w.start_options, '$.launch.requested.agent')), '')
            )
          END = 'claude'
        ) AS claude,
        (
          w.state = 'failed'
          AND (
            d.termination_reason = 'operator_close'
            OR w.stage IN ('setup_start', 'setup_wait')
          )
        ) AS skip_unfetched,
        (
          w.state = 'failed'
          AND d.termination_reason IS NOT 'operator_close'
          AND w.stage IN ('agent_readiness', 'dispatch_input')
        ) AS ri_failed
      FROM (
        SELECT dispatch_id, state, stage, agent_terminal_handle, start_options
        FROM worker_dispatches
        ORDER BY rowid DESC
        LIMIT ?
      ) w
      JOIN dispatch_contexts d ON d.id = w.dispatch_id
      WHERE julianday(d.created_at) < ?
    `)
    let reachedOlderWin = false
    for (const r of winStmt.iterate(WIN32_WORKER_SCAN_LIMIT, createdEndJd)) {
      if (typeof r.jd === 'number' && r.jd < startJd) {
        reachedOlderWin = true
        break
      }
      if (
        r.claude === 1 &&
        !(r.skip_unfetched === 1 && !nonEmpty(r.fetched)) &&
        nonEmpty(r.handle) &&
        !isStructuredWorkerHandle(r.handle) &&
        !r.handle.startsWith('orca_session_id:') &&
        isNativeLocalHostScope(r.host_scope)
      ) {
        p.win32_claude_terminal_workers++
        p.win32_claude_terminal_brief_fetched += nonEmpty(r.fetched) ? 1 : 0
        p.win32_claude_terminal_readiness_or_input_failed += r.ri_failed === 1 ? 1 : 0
      }
    }
    if (!reachedOlderWin) {
      const boundary = db
        .prepare('SELECT 0 AS older FROM worker_dispatches ORDER BY rowid DESC LIMIT 1 OFFSET ?')
        .get(WIN32_WORKER_SCAN_LIMIT - 1)
      requireCompleteDay('Windows workers', boundary)
    }
  }

  const empty = !Object.values(p).some((value) => typeof value === 'number' && value > 0)
  return { empty, payload: p }
}
