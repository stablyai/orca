import type { RelayDatabase, SqlRow } from '../../database/database.js'
import { REGIONAL_REHOME_DEFAULT_HOST_COOLDOWN_MS } from '../../database/schema/assignment-tables.js'
import { rehomeSourceRegionAllowed } from './idle-regional-rehome-selection.js'
import { REGIONAL_REHOME_ABORT_REPORT_WINDOW_MS } from './regional-rehome-abort-reason.js'
import {
  REGIONAL_REHOME_CONCURRENT_LIMIT,
  REGION_DECISION_TTL_MS
} from './region-correction-state.js'

export type RegionCorrectionPreview = {
  observedAt: number
  newClaimsEnabled: boolean
  cohortPercent: number
  openMigrations: number
  availableMigrationSlots: number
  globalSafetyFailure: string | null
  counts: Record<string, number>
  // Rehomes rolled back to their source in the last day, by the reason the
  // sweep recorded. A rising `host_not_arrived` is what a leak looks like
  // before it fills the concurrency budget; `unattributed` covers the abort
  // paths that settle an attempt without naming one.
  abortedLast24Hours: Record<string, number>
}

type PreviewInput = {
  database: RelayDatabase
  now: number
  heartbeatTtlMs: number
  cohortPercent: number
  globalSafetyFailure: string | null
  directorRegion?: string
  connectionHeadroom: ReadonlyMap<string, boolean>
  cellIsClean: (safety: SqlRow | undefined, runtime: SqlRow, now: number) => boolean
}

type MoveRules = PreviewInput & {
  maxAge: number
  cooldown: number
  openMigrations: number
  available: (cell: SqlRow) => boolean
  isClean: (cell: SqlRow) => boolean
}

// Why the host may not leave its cell; null when it may.
function stayReason(host: SqlRow, source: SqlRow | undefined, rules: MoveRules): string | null {
  const { now } = rules
  if (host.generation == null) {
    return 'no-verified-decision'
  }
  if (Number(host.expires_at) <= now || Number(host.observed_at) < now - rules.maxAge) {
    return 'expired'
  }
  if (
    Number(host.decision_epoch) !== Number(host.assignment_epoch) ||
    host.incumbent_region !== source?.region
  ) {
    return 'basis-changed'
  }
  if (
    host.outcome !== 'conclusive' ||
    Number(host.policy_version) !== 1 ||
    host.preferred_region == null
  ) {
    return 'inconclusive-or-insufficient-improvement'
  }
  if (Number(host.cohort_bucket) >= rules.cohortPercent) {
    return 'outside-cohort'
  }
  if (Number(host.open_migrations) > 0) {
    return 'migration-open'
  }
  if (host.last_attempt_at != null && Number(host.last_attempt_at) > now - rules.cooldown) {
    return 'host-cooldown'
  }
  if (!source || !rules.available(source)) {
    return 'source-ineligible'
  }
  if (Number(host.capable_controls) === 0) {
    return 'source-control-unsupported-or-inactive'
  }
  if (!rules.isClean(source)) {
    return 'source-unclean'
  }
  return rehomeSourceRegionAllowed(String(source.region), rules.directorRegion)
    ? null
    : 'source-outside-director-region'
}

// What keeps a host that may leave from getting a cell in its region, or `eligible:…`.
function moveOutcome(host: SqlRow, cells: SqlRow[], rules: MoveRules): string {
  const targets = cells.filter(
    (cell) =>
      cell.cell_id !== host.cell_id &&
      cell.region === host.preferred_region &&
      rules.available(cell)
  )
  const clean = targets.filter(rules.isClean)
  const capacity = clean.filter(
    (cell) =>
      rules.connectionHeadroom.get(String(cell.cell_id)) !== false &&
      Number(cell.reserved_requests) + Number(host.source_units) + 1 <=
        Number(cell.capacity_requests)
  )
  if (targets.length === 0) {
    return 'no-eligible-target'
  }
  if (clean.length === 0) {
    return 'target-unclean'
  }
  if (capacity.length === 0) {
    return 'no-target-headroom'
  }
  if (rules.globalSafetyFailure) {
    return 'global-safety-blocked'
  }
  return rules.openMigrations >= REGIONAL_REHOME_CONCURRENT_LIMIT
    ? 'concurrent-migration-cap'
    : `eligible:${host.incumbent_region}-to-${host.preferred_region}`
}

export async function previewRegionalRehomeEligibility(
  input: PreviewInput
): Promise<RegionCorrectionPreview> {
  const { database, now } = input
  const [hosts, cells, runtimeRows, capabilityRows, safetyRows, controls, migrations, aborts] =
    await Promise.all([
      database.query(
        `SELECT assignment.cell_id, assignment.assignment_epoch,
      decision.generation, decision.assignment_epoch AS decision_epoch, decision.expires_at,
      decision.incumbent_region, decision.preferred_region, decision.outcome, decision.policy_version,
      decision.observed_at, decision.cohort_bucket,
      (SELECT MAX(attempt.created_at) FROM relay_region_rehome_attempts attempt
       WHERE attempt.user_id = assignment.user_id AND attempt.relay_host_id = assignment.relay_host_id) AS last_attempt_at,
      (SELECT COUNT(*) FROM relay_assignment_migrations migration
       WHERE migration.user_id = assignment.user_id AND migration.relay_host_id = assignment.relay_host_id
         AND migration.completed_at IS NULL AND migration.aborted_at IS NULL) AS open_migrations,
      (SELECT COALESCE(SUM(lease.request_units),0) FROM relay_assignment_activity_leases lease
       WHERE lease.user_id = assignment.user_id AND lease.relay_host_id = assignment.relay_host_id
         AND lease.cell_id = assignment.cell_id) AS source_units,
      (SELECT COUNT(*) FROM relay_control_capabilities host_capability
       JOIN relay_assignment_activity_leases lease ON lease.user_id = host_capability.user_id
         AND lease.relay_host_id = host_capability.relay_host_id AND lease.activity_id = host_capability.activity_id
       JOIN relay_cell_runtime runtime ON runtime.cell_id = host_capability.cell_id
         AND runtime.cell_incarnation = host_capability.cell_incarnation
       WHERE host_capability.user_id = assignment.user_id AND host_capability.relay_host_id = assignment.relay_host_id
         AND host_capability.cell_id = assignment.cell_id AND host_capability.assignment_epoch = assignment.assignment_epoch
         AND host_capability.idle_regional_rehome = 1 AND lease.activity_kind = 'control'
         AND lease.activity_id NOT LIKE 'control-pending:%' AND lease.expires_at > ?
         AND lease.updated_at >= runtime.started_at) AS capable_controls
      FROM relay_assignments assignment LEFT JOIN relay_region_decisions decision
        ON decision.user_id = assignment.user_id AND decision.relay_host_id = assignment.relay_host_id`,
        [now]
      ),
      database.query(`SELECT cell.*, region.region, admission.admission_state FROM relay_cells cell
      LEFT JOIN relay_cell_regions region ON region.cell_id = cell.cell_id
      LEFT JOIN relay_cell_admission admission ON admission.cell_id = cell.cell_id`),
      database.query(`SELECT * FROM relay_cell_runtime`),
      database.query(`SELECT * FROM relay_cell_capabilities`),
      database.query(`SELECT * FROM relay_cell_rehome_safety`),
      database.query(`SELECT * FROM relay_region_rehome_control WHERE control_id = 'global'`),
      database.query(
        `SELECT COUNT(*) AS count FROM relay_assignment_migrations WHERE completed_at IS NULL AND aborted_at IS NULL`
      ),
      database.query(
        `SELECT COALESCE(abort_reason, 'unattributed') AS reason, COUNT(*) AS count
         FROM relay_region_rehome_attempts WHERE aborted_at >= ?
         GROUP BY COALESCE(abort_reason, 'unattributed')`,
        [now - REGIONAL_REHOME_ABORT_REPORT_WINDOW_MS]
      )
    ])
  const byCell = (rows: SqlRow[]) => new Map(rows.map((row) => [String(row.cell_id), row]))
  const runtimes = byCell(runtimeRows)
  const capabilities = byCell(capabilityRows)
  const safety = byCell(safetyRows)
  const inventory = byCell(cells)
  const control = controls[0]
  const cooldown = Number(control?.host_cooldown_ms ?? REGIONAL_REHOME_DEFAULT_HOST_COOLDOWN_MS)
  const maxAge = Number(control?.preference_max_age_ms ?? REGION_DECISION_TTL_MS)
  const openMigrations = Number(migrations[0]?.count ?? 0)
  const counts: Record<string, number> = {}
  const available = (cell: SqlRow): boolean => {
    const id = String(cell.cell_id)
    const runtime = runtimes.get(id)
    const capability = capabilities.get(id)
    return (
      Number(cell.enabled) === 1 &&
      cell.admission_state === 'general' &&
      cell.region != null &&
      runtime !== undefined &&
      Number(runtime.ready) === 1 &&
      Number(runtime.last_heartbeat_at) > now - input.heartbeatTtlMs &&
      capability !== undefined &&
      capability.cell_incarnation === runtime.cell_incarnation &&
      Number(capability.regional_rehome_protocol) >= 3
    )
  }
  const isClean = (cell: SqlRow): boolean => {
    const id = String(cell.cell_id)
    return input.cellIsClean(safety.get(id), runtimes.get(id)!, now)
  }
  const rules: MoveRules = { ...input, maxAge, cooldown, openMigrations, available, isClean }
  for (const host of hosts) {
    const source = inventory.get(String(host.cell_id))
    const reason = stayReason(host, source, rules) ?? moveOutcome(host, cells, rules)
    counts[reason] = (counts[reason] ?? 0) + 1
  }
  return {
    observedAt: now,
    newClaimsEnabled: Number(control?.enabled ?? 0) === 1,
    cohortPercent: input.cohortPercent,
    openMigrations,
    availableMigrationSlots: Math.max(0, REGIONAL_REHOME_CONCURRENT_LIMIT - openMigrations),
    globalSafetyFailure: input.globalSafetyFailure,
    counts,
    abortedLast24Hours: Object.fromEntries(
      aborts.map((row) => [String(row.reason), Number(row.count)])
    )
  }
}
