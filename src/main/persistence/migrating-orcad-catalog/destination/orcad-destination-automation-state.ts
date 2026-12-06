import { decodeSavedLocalAutomationRun } from '../../restoring-sessions/saved-local-terminal-ids'
import { automationCanonicalDefinition } from '../../../../shared/automations/launch/automation-launch-setup'
import {
  MAX_AUTOMATION_RUNS_PER_AUTOMATION,
  MAX_SKIPPED_PRECHECK_RUNS_PER_AUTOMATION
} from '../../../../shared/automations/history/automation-run-retention'
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../../../../shared/automations/history/automation-run'
import type { Automation } from '../../../../shared/automations/automation-definition'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { serializeOrcadMigrationValue } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import { reseedOffZoneNextRuns } from '../../scheduling-automations/automation-zone-reseed'
import { selectNewRows } from '../catalog-commit/orcad-catalog-row-identity'

export type PreparedOrcadMigrationAutomationState = {
  incomingAutomations: Automation[]
  incomingRuns: AutomationRun[]
  newAutomations: Automation[]
  newRuns: AutomationRun[]
}

// The next run is this host's schedule state (re-seeded on its own clock), not the row's identity.
function sameAutomationConfiguration(current: Automation, incoming: Automation): boolean {
  const { nextRunAt: _current, ...currentConfiguration } = current
  const { nextRunAt: _incoming, ...incomingConfiguration } = incoming
  return (
    serializeOrcadMigrationValue(currentConfiguration) ===
    serializeOrcadMigrationValue(incomingConfiguration)
  )
}

export function prepareOrcadMigrationAutomationState(
  automations: readonly Automation[] | undefined,
  runs: readonly AutomationRun[] | undefined,
  state: PersistedState
): PreparedOrcadMigrationAutomationState {
  const incomingAutomations = (automations ?? []).map((entry) =>
    structuredClone(automationCanonicalDefinition(entry))
  )
  const incomingRuns = (runs ?? []).map((entry) =>
    decodeSavedLocalAutomationRun(structuredClone(entry))
  )
  // The destination is a server, which reads a row's saved zone; a next run the source computed on
  // its own clock would otherwise start one fake Missed or late run there.
  const newAutomations = reseedOffZoneNextRuns(
    selectNewRows(
      incomingAutomations,
      state.automations,
      dormantConflict('automation'),
      sameAutomationConfiguration
    ),
    'runtime'
  ).automations
  const newRuns = selectNewRows(
    incomingRuns,
    state.automationRuns,
    dormantConflict('automation_run')
  )
  assertRunOwnersExist(incomingAutomations, incomingRuns, state.automations)
  assertRunRetentionCapacity(incomingAutomations, incomingRuns, state.automationRuns)
  return { incomingAutomations, incomingRuns, newAutomations, newRuns }
}

export function applyPreparedOrcadMigrationAutomationState(
  prepared: PreparedOrcadMigrationAutomationState,
  state: PersistedState
): void {
  if (prepared.newAutomations.length > 0) {
    state.automations = [...state.automations, ...prepared.newAutomations]
  }
  if (prepared.newRuns.length > 0) {
    state.automationRuns = [...state.automationRuns, ...prepared.newRuns]
  }
}

function assertRunOwnersExist(
  incomingAutomations: readonly Automation[],
  incomingRuns: readonly AutomationRun[],
  existingAutomations: readonly Automation[]
): void {
  const automationIds = new Set([
    ...existingAutomations.map((entry) => entry.id),
    ...incomingAutomations.map((entry) => entry.id)
  ])
  for (const run of incomingRuns) {
    if (!automationIds.has(run.automationId)) {
      throw new Error(`orcad_migration_dormant_automation_run_owner_missing:${run.id}`)
    }
  }
}

function assertRunRetentionCapacity(
  incomingAutomations: readonly Automation[],
  incomingRuns: readonly AutomationRun[],
  existingRuns: readonly AutomationRun[]
): void {
  const incomingAutomationIds = new Set(incomingAutomations.map((entry) => entry.id))
  // Why: retention keeps skipped_precheck rows under their own cap, so count the two groups separately.
  const idsByAutomation = new Map<string, { real: Set<string>; skipped: Set<string> }>()
  for (const run of [
    ...existingRuns.filter((entry) => incomingAutomationIds.has(entry.automationId)),
    ...incomingRuns
  ]) {
    if (!isFinalAutomationRunStatus(run.status)) {
      throw new Error(`orcad_migration_dormant_automation_run_active:${run.automationId}`)
    }
    const groups = idsByAutomation.get(run.automationId) ?? {
      real: new Set<string>(),
      skipped: new Set<string>()
    }
    groups[run.status === 'skipped_precheck' ? 'skipped' : 'real'].add(run.id)
    idsByAutomation.set(run.automationId, groups)
  }
  for (const [automationId, groups] of idsByAutomation) {
    if (
      groups.real.size > MAX_AUTOMATION_RUNS_PER_AUTOMATION ||
      groups.skipped.size > MAX_SKIPPED_PRECHECK_RUNS_PER_AUTOMATION
    ) {
      throw new Error(`orcad_migration_dormant_automation_run_capacity:${automationId}`)
    }
  }
}

function dormantConflict(label: string): (id: string) => string {
  return (id) => `orcad_migration_dormant_id_conflict:${label}:${id}`
}
