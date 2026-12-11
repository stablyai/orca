import type { ChartRunSummary } from '../../../../../shared/orchestration/charts/chart-live-types'
import {
  OrchestrationChartBlueprintSchema,
  type ChartShape,
  type OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import type { OrchestrationDb } from '../orchestration-db'
import type { RunBlueprintRecord, SaveRunBlueprintInput } from './chart-store-types'

type RunBlueprintRow = {
  run_id: string
  chart_id: string | null
  chart_name: string
  shape: ChartShape
  blueprint_json: string
  launch_worktree_id: string | null
  stopped_at: string | null
  stop_reason: string | null
  created_at: string
}

type ChartBackedRunSummaryRow = {
  run_id: string
  chart_id: string | null
  chart_name: string
  shape: ChartShape
  objective: string
  created_at: string
  updated_at: string
  active_seat_count: number
  refusal_count: number
}

function parseStoredBlueprint(rawJson: string): OrchestrationChartBlueprint {
  const parsedJson: unknown = JSON.parse(rawJson)
  return OrchestrationChartBlueprintSchema.parse(parsedJson)
}

function toRunBlueprintRecord(row: RunBlueprintRow): RunBlueprintRecord {
  return {
    runId: row.run_id,
    chartId: row.chart_id,
    chartName: row.chart_name,
    shape: row.shape,
    blueprint: parseStoredBlueprint(row.blueprint_json),
    launchWorktreeId: row.launch_worktree_id,
    stoppedAt: row.stopped_at ?? null,
    stopReason: row.stop_reason ?? null,
    createdAt: row.created_at
  }
}

const RUN_BLUEPRINT_COLS =
  'run_id, chart_id, chart_name, shape, blueprint_json, launch_worktree_id, stopped_at, stop_reason, created_at'

function hasAnyRunBlueprints(this: OrchestrationDb): boolean {
  if (this.hasAnyRunBlueprintsCache === undefined) {
    const row = this.db.prepare('SELECT 1 FROM orchestration_run_blueprints LIMIT 1').get()
    this.hasAnyRunBlueprintsCache = row !== undefined
  }
  return this.hasAnyRunBlueprintsCache
}

function saveRunBlueprintSnapshot(
  this: OrchestrationDb,
  input: SaveRunBlueprintInput
): RunBlueprintRecord {
  const normalized = OrchestrationChartBlueprintSchema.parse(input.blueprint)
  this.db
    .prepare(
      `INSERT INTO orchestration_run_blueprints (
         run_id, chart_id, chart_name, shape, blueprint_json, launch_worktree_id
       )
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET
         chart_id = excluded.chart_id,
         chart_name = excluded.chart_name,
         shape = excluded.shape,
         blueprint_json = excluded.blueprint_json,
         launch_worktree_id = COALESCE(excluded.launch_worktree_id, orchestration_run_blueprints.launch_worktree_id)`
    )
    .run(
      input.runId,
      input.chartId ?? null,
      normalized.name,
      normalized.shape,
      JSON.stringify(normalized),
      input.launchWorktreeId ?? null
    )
  this.hasAnyRunBlueprintsCache = true
  const row = this.db
    .prepare(
      `SELECT ${RUN_BLUEPRINT_COLS}
       FROM orchestration_run_blueprints WHERE run_id = ?`
    )
    .get(input.runId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: row was just upserted for run_id.
  return toRunBlueprintRecord(row as RunBlueprintRow)
}

function getRunBlueprint(this: OrchestrationDb, runId: string): RunBlueprintRecord | null {
  if (!this.hasAnyRunBlueprints()) {
    return null
  }
  const row = this.db
    .prepare(
      `SELECT ${RUN_BLUEPRINT_COLS}
       FROM orchestration_run_blueprints WHERE run_id = ?`
    )
    .get(runId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches RunBlueprintRow.
  return row ? toRunBlueprintRecord(row as RunBlueprintRow) : null
}

function updateRunBlueprintSnapshot(
  this: OrchestrationDb,
  runId: string,
  blueprint: OrchestrationChartBlueprint
): RunBlueprintRecord | null {
  if (!this.hasAnyRunBlueprints()) {
    return null
  }
  const normalized = OrchestrationChartBlueprintSchema.parse(blueprint)
  const info = this.db
    .prepare(
      `UPDATE orchestration_run_blueprints
       SET chart_name = ?, shape = ?, blueprint_json = ?
       WHERE run_id = ?`
    )
    .run(normalized.name, normalized.shape, JSON.stringify(normalized), runId)
  if (info.changes === 0) {
    return null
  }
  return this.getRunBlueprint(runId)
}

function listChartBackedRuns(this: OrchestrationDb, limit = 50): ChartRunSummary[] {
  if (!this.hasAnyRunBlueprints()) {
    return []
  }
  const boundedLimit = Math.max(1, Math.min(Math.trunc(limit), 100))
  const rows = this.db
    .prepare(
      `SELECT
         b.run_id,
         b.chart_id,
         b.chart_name,
         b.shape,
         COALESCE(r.objective, '') AS objective,
         b.created_at,
         COALESCE(
           (SELECT MAX(sb.updated_at) FROM orchestration_seat_bindings sb WHERE sb.run_id = b.run_id),
           b.created_at
         ) AS updated_at,
         (
           SELECT COUNT(*) FROM orchestration_seat_bindings sb
           WHERE sb.run_id = b.run_id AND sb.status NOT IN ('done', 'failed', 'vacant')
         ) AS active_seat_count,
         (
           SELECT COUNT(*) FROM orchestration_chart_refusals cr
           WHERE cr.run_id = b.run_id
         ) AS refusal_count
       FROM orchestration_run_blueprints b
       INNER JOIN runs r ON r.id = b.run_id
       ORDER BY updated_at DESC, b.rowid DESC
       LIMIT ?`
    )
    .all(boundedLimit)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches ChartBackedRunSummaryRow.
  return (rows as ChartBackedRunSummaryRow[]).map((row) => ({
    runId: row.run_id,
    chartId: row.chart_id,
    chartName: row.chart_name,
    shape: row.shape,
    objective: row.objective,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    activeSeatCount: row.active_seat_count,
    refusalCount: row.refusal_count
  }))
}

function stopChartRun(
  this: OrchestrationDb,
  runId: string,
  reason = 'Stopped at quality gate.'
): RunBlueprintRecord | null {
  if (!this.hasAnyRunBlueprints()) {
    return null
  }
  this.db
    .prepare(
      `UPDATE orchestration_run_blueprints
       SET stopped_at = COALESCE(stopped_at, datetime('now')),
           stop_reason = COALESCE(stop_reason, ?)
       WHERE run_id = ?`
    )
    .run(reason, runId)
  return this.getRunBlueprint(runId)
}

export function attachChartRunBlueprintStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    hasAnyRunBlueprints,
    saveRunBlueprintSnapshot,
    getRunBlueprint,
    updateRunBlueprintSnapshot,
    stopChartRun,
    listChartBackedRuns
  })
}
