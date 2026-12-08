import {
  OrchestrationChartBlueprintSchema,
  type ChartShape
} from '../../../../../shared/orchestration/charts/chart-schema'
import { isValidChartSlug } from '../../../../../shared/orchestration/charts/chart-slug'
import { OrchestrationError } from '../../orchestration-error'
import { generateId } from '../generated-id'
import type { OrchestrationDb } from '../orchestration-db'
import { attachChartRunBlueprintStore } from './chart-run-blueprint-store'
import { attachChartRunStateStore } from './chart-run-state-store'
import type { SaveProfileChartInput, StoredProfileChart } from './chart-store-types'

type ProfileChartRow = {
  id: string
  slug: string
  name: string
  shape: ChartShape
  blueprint_json: string
  created_at: string
  updated_at: string
}

function toStoredProfileChart(row: ProfileChartRow): StoredProfileChart {
  const parsedJson: unknown = JSON.parse(row.blueprint_json)
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    shape: row.shape,
    blueprint: OrchestrationChartBlueprintSchema.parse(parsedJson),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function listProfileCharts(this: OrchestrationDb): StoredProfileChart[] {
  const rows = this.db
    .prepare(
      `SELECT id, slug, name, shape, blueprint_json, created_at, updated_at
       FROM orchestration_charts
       ORDER BY updated_at DESC, rowid DESC`
    )
    .all()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches ProfileChartRow.
  return (rows as ProfileChartRow[]).map(toStoredProfileChart)
}

function getProfileChart(this: OrchestrationDb, idOrSlug: string): StoredProfileChart | null {
  const key = idOrSlug.trim()
  if (!key) {
    return null
  }
  const byId = this.db
    .prepare(
      `SELECT id, slug, name, shape, blueprint_json, created_at, updated_at
       FROM orchestration_charts WHERE id = ?`
    )
    .get(key)
  if (byId) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches ProfileChartRow.
    return toStoredProfileChart(byId as ProfileChartRow)
  }
  const bySlug = this.db
    .prepare(
      `SELECT id, slug, name, shape, blueprint_json, created_at, updated_at
       FROM orchestration_charts WHERE slug = ?`
    )
    .get(key)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches ProfileChartRow.
  return bySlug ? toStoredProfileChart(bySlug as ProfileChartRow) : null
}

function saveProfileChart(this: OrchestrationDb, input: SaveProfileChartInput): StoredProfileChart {
  if (!isValidChartSlug(input.slug)) {
    throw new OrchestrationError('invalid_chart', `Invalid chart slug "${input.slug}".`)
  }
  const { projectId: _ignoredProjectId, id: rawId, ...rest } = input
  const resolvedId = rawId && rawId.trim().length > 0 ? rawId.trim() : generateId('chart')
  const updatedAt =
    rest.updatedAt && rest.updatedAt.trim().length > 0
      ? rest.updatedAt.trim()
      : new Date().toISOString()
  const normalized = OrchestrationChartBlueprintSchema.parse({
    ...rest,
    id: resolvedId,
    scope: 'profile',
    updatedAt
  })

  this.db.exec('SAVEPOINT save_profile_chart')
  try {
    const slugOwner = this.db
      .prepare('SELECT id FROM orchestration_charts WHERE slug = ?')
      .get(normalized.slug)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: single id column selected.
    const existingOwner = slugOwner as { id: string } | undefined
    if (existingOwner && existingOwner.id !== normalized.id) {
      throw new OrchestrationError(
        'chart_slug_conflict',
        `Another profile chart already uses slug "${normalized.slug}".`,
        { slug: normalized.slug, existingId: existingOwner.id }
      )
    }
    this.db
      .prepare(
        `INSERT INTO orchestration_charts (id, slug, name, shape, blueprint_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           slug = excluded.slug,
           name = excluded.name,
           shape = excluded.shape,
           blueprint_json = excluded.blueprint_json,
           updated_at = excluded.updated_at`
      )
      .run(
        normalized.id,
        normalized.slug,
        normalized.name,
        normalized.shape,
        JSON.stringify(normalized),
        normalized.updatedAt
      )
    this.db.exec('RELEASE save_profile_chart')
  } catch (error) {
    try {
      this.db.exec('ROLLBACK TO save_profile_chart')
      this.db.exec('RELEASE save_profile_chart')
    } catch {
      // Preserve primary error if savepoint rollback fails.
    }
    throw error
  }
  const saved = this.getProfileChart(normalized.id)
  if (!saved) {
    throw new OrchestrationError('chart_save_failed', 'Saved profile chart could not be read back.')
  }
  return saved
}

function deleteProfileChart(this: OrchestrationDb, idOrSlug: string): boolean {
  const key = idOrSlug.trim()
  if (!key) {
    return false
  }
  const byId = this.db.prepare('DELETE FROM orchestration_charts WHERE id = ?').run(key)
  if (byId.changes > 0) {
    return true
  }
  const bySlug = this.db.prepare('DELETE FROM orchestration_charts WHERE slug = ?').run(key)
  return bySlug.changes > 0
}

export function attachChartStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    listProfileCharts,
    getProfileChart,
    saveProfileChart,
    deleteProfileChart
  })
  attachChartRunBlueprintStore(ctor)
  attachChartRunStateStore(ctor)
}
