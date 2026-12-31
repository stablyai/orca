// Electron-free read-only daily automation-run projection for the orchestration reader worker thread.
import type Database from '../../../../sqlite/sync-database'
import { isAutomationRunDailyFailureCode } from '#shared/automations/history/automation-run-failure-copy'
import { AUTOMATION_RUN_CANCELLED_ERROR } from '#shared/automations/history/automation-run'
import { AUTOMATION_RUNS_COUNT_KEYS } from '#shared/telemetry/orchestration-outcome-fields'
import type * as S from '#shared/telemetry/schemas/telemetry-orchestration-outcome-event-schemas'
import * as M from '../../../../persistence/profile-state/automation-runs/profile-state-automation-runs-model'

type AutoPayload = Omit<S.AutomationRunsDailyProps, 'sample_rate'>

const AUTO_SCAN_LIMIT = 10_000

export const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0

export function requireCompleteDay(source: string, overflow: unknown) {
  if (overflow) {
    throw new Error(`${source} scan limit exceeded`)
  }
}

export function zeroOutcomePayload<T>(usageDay: string, keys: readonly string[]): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys match target schema.
  return { usage_day: usageDay, ...Object.fromEntries(keys.map((k) => [k, 0])) } as T
}

export function readAutomationRunsDailyOutcomes(
  db: Database.Database,
  args: { usageDay: string }
): { empty: boolean; payload: AutoPayload } {
  const p = zeroOutcomePayload<AutoPayload>(args.usageDay, AUTOMATION_RUNS_COUNT_KEYS)
  const meta = db
    .prepare(`SELECT presence FROM ${M.PROFILE_STATE_AUTOMATION_RUNS_META_TABLE} WHERE domain = ?`)
    .get(M.AUTOMATION_RUNS_DOMAIN)
  if (meta?.presence !== M.AUTOMATION_RUNS_ARRAY) {
    return { empty: true, payload: p }
  }
  const start = Date.parse(args.usageDay)
  const overflow = db
    .prepare(
      `SELECT 1 FROM ${M.PROFILE_STATE_AUTOMATION_RUNS_TABLE} ORDER BY ordinal DESC LIMIT 1 OFFSET ?`
    )
    .get(AUTO_SCAN_LIMIT)
  requireCompleteDay('automation runs', overflow)
  const stmt = db.prepare(`
    SELECT
      json_extract(payload, '$.status') AS status,
      json_extract(payload, '$.errorCode') AS error_code,
      json_extract(payload, '$.error') = ? AS cancelled,
      json_extract(payload, '$.chatSessionId') AS chat,
      json_extract(payload, '$.terminalSessionId') AS session,
      json_extract(payload, '$.terminalPaneKey') AS pane,
      json_extract(payload, '$.terminalPtyId') AS pty,
      json_extract(payload, '$.launchedAt') AS launched,
      json_extract(payload, '$.sessionKind') AS kind
    FROM (
      SELECT payload
      FROM ${M.PROFILE_STATE_AUTOMATION_RUNS_TABLE}
      ORDER BY ordinal DESC
      LIMIT ?
    ) r
    WHERE CASE
      WHEN json_valid(r.payload) THEN
        json_extract(r.payload, '$.createdAt') >= ?
        AND json_extract(r.payload, '$.createdAt') < ?
    END
  `)
  let total = 0
  for (const r of stmt.iterate(
    AUTOMATION_RUN_CANCELLED_ERROR,
    AUTO_SCAN_LIMIT,
    start,
    start + 86_400_000
  )) {
    const surface = nonEmpty(r.chat)
      ? 'chat'
      : nonEmpty(r.session) || nonEmpty(r.pane) || nonEmpty(r.pty)
        ? 'terminal'
        : typeof r.launched !== 'number'
          ? 'prelaunch'
          : r.kind === 'chat'
            ? 'chat'
            : 'terminal'
    const code = r.error_code
    if (r.status === 'completed') {
      p[`${surface}_completed`]++
    } else if (r.status === 'pending' || r.status === 'dispatching' || r.status === 'dispatched') {
      p[`${surface}_open`]++
    } else if (r.status !== 'dispatch_failed') {
      continue
    } else if (r.cancelled === 1 || code === 'runCancelled') {
      p[`${surface}_cancelled`]++
    } else {
      p[`${surface}_failed`]++
      if (!nonEmpty(code)) {
        p.failed_missing_code++
        if (surface === 'chat') {
          p.chat_failed_uncoded = (p.chat_failed_uncoded ?? 0) + 1
        } else if (surface === 'terminal') {
          p.terminal_failed_uncoded = (p.terminal_failed_uncoded ?? 0) + 1
        }
      } else if (isAutomationRunDailyFailureCode(code)) {
        const fk: S.AutomationFailureCodeField = `failed_code_${code}`
        p[fk] = (p[fk] ?? 0) + 1
      } else {
        p.failed_unrecognized_code++
        if (surface === 'chat') {
          p.chat_failed_uncoded = (p.chat_failed_uncoded ?? 0) + 1
        } else if (surface === 'terminal') {
          p.terminal_failed_uncoded = (p.terminal_failed_uncoded ?? 0) + 1
        }
      }
    }
    total++
  }
  return { empty: total === 0, payload: p }
}
