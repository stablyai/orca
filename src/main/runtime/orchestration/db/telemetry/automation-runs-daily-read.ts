// Electron-free read-only daily automation-run projection for the orchestration reader worker thread.
import type Database from '../../../../sqlite/sync-database'
import { AUTOMATION_RUN_FAILURE_COPY } from '../../../../../shared/automations/history/automation-run-failure-copy'
import { AUTOMATION_RUN_CANCELLED_ERROR } from '../../../../../shared/automations/history/automation-run'
import {
  AUTOMATION_RUNS_COUNT_KEYS,
  DAILY_OUTCOME_MAX
} from '../../../../../shared/telemetry/orchestration-outcome-fields'
import type * as S from '../../../../../shared/telemetry/schemas/telemetry-orchestration-outcome-event-schemas'
import * as M from '../../../../persistence/profile-state/automation-runs/profile-state-automation-runs-model'

type AutoPayload = Omit<S.AutomationRunsDailyProps, 'sample_rate'>

const AUTO_SCAN_LIMIT = 5_000

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0

function incOwn(obj: Record<string, unknown>, key: string): boolean {
  if (!Object.hasOwn(obj, key) || typeof obj[key] !== 'number') {
    return false
  }
  obj[key] += 1
  return true
}

export function clampOutcomeCounts<T extends Record<string, unknown>>(obj: T): T {
  const rec: Record<string, unknown> = obj
  for (const [k, v] of Object.entries(rec)) {
    if (typeof v === 'number' && v > DAILY_OUTCOME_MAX) {
      rec[k] = DAILY_OUTCOME_MAX
    }
  }
  return obj
}

export function zeroOutcomePayload<T>(usageDay: string, keys: readonly string[]): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys match target schema.
  return { usage_day: usageDay, ...Object.fromEntries(keys.map((k) => [k, 0])) } as T
}

export function readAutomationRunsDailyOutcomes(
  db: Database.Database,
  args: { usageDay: string; windowStartMs: number; windowEndMs: number }
): { empty: boolean; payload: AutoPayload } {
  const p = zeroOutcomePayload<AutoPayload>(args.usageDay, AUTOMATION_RUNS_COUNT_KEYS)
  const meta = db
    .prepare(`SELECT presence FROM ${M.PROFILE_STATE_AUTOMATION_RUNS_META_TABLE} WHERE domain = ?`)
    .get(M.AUTOMATION_RUNS_DOMAIN)
  if (meta?.presence !== M.AUTOMATION_RUNS_ARRAY) {
    return { empty: true, payload: p }
  }
  const boundary = db
    .prepare(
      `
      SELECT
        CASE
          WHEN json_valid(payload) THEN json_extract(payload, '$.createdAt')
        END AS created_at
      FROM ${M.PROFILE_STATE_AUTOMATION_RUNS_TABLE}
      ORDER BY ordinal DESC
      LIMIT 1 OFFSET ?
    `
    )
    .get(AUTO_SCAN_LIMIT - 1)
  if (
    boundary &&
    !(typeof boundary.created_at === 'number' && boundary.created_at < args.windowStartMs)
  ) {
    throw new Error('automation runs daily scan limit exceeded')
  }
  const stmt = db.prepare(`
    SELECT
      json_extract(r.payload, '$.status') AS status,
      json_extract(r.payload, '$.errorCode') AS error_code,
      (
        json_extract(r.payload, '$.errorCode') = 'runCancelled'
        OR json_extract(r.payload, '$.error') = ?
      ) AS cancelled,
      CASE
        WHEN NULLIF(json_extract(r.payload, '$.chatSessionId'), '') IS NOT NULL THEN 'chat'
        WHEN NULLIF(json_extract(r.payload, '$.terminalSessionId'), '') IS NOT NULL
          OR NULLIF(json_extract(r.payload, '$.terminalPaneKey'), '') IS NOT NULL
          OR NULLIF(json_extract(r.payload, '$.terminalPtyId'), '') IS NOT NULL THEN 'terminal'
        WHEN json_type(r.payload, '$.launchedAt') IN ('integer', 'real') THEN
          CASE
            WHEN json_extract(r.payload, '$.sessionKind') = 'chat' THEN 'chat'
            ELSE 'terminal'
          END
        ELSE 'prelaunch'
      END AS surface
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
    args.windowStartMs,
    args.windowEndMs
  )) {
    if (typeof r.status !== 'string') {
      continue
    }
    const s = r.surface === 'chat' || r.surface === 'terminal' ? r.surface : 'prelaunch'
    const key =
      r.status === 'completed'
        ? `${s}_completed`
        : r.status === 'dispatch_failed'
          ? `${s}_${r.cancelled === 1 ? 'cancelled' : 'failed'}`
          : r.status === 'pending' || r.status === 'dispatching' || r.status === 'dispatched'
            ? `${s}_open`
            : r.status.startsWith('skipped_')
              ? r.status
              : ''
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
  return { empty: total === 0, payload: clampOutcomeCounts(p) }
}
