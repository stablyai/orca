import { getAutomationRunRepoId } from '#shared/automations/history/automation-run-identity'
import type { OrcadMigrationManifest } from '#shared/orcad-migration/orcad-migration-manifest'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import {
  createOrcadMigrationSourceScope,
  orcadMigrationOwnsRepoId
} from '../catalog/orcad-source-scope'

/** Include rows a downgraded build added to moved projects. */
export function subtractOrcadMigrationSourceAutomationState(
  state: PersistedState,
  manifest: OrcadMigrationManifest
): void {
  const scope = createOrcadMigrationSourceScope({
    source: manifest.source,
    catalog: manifest.payload,
    repos: state.repos
  })
  const automationIds = new Set([
    ...(manifest.payload.dormantState?.automations ?? []).map((entry) => entry.id),
    ...state.automations
      .filter(
        (entry) =>
          orcadMigrationOwnsRepoId(scope, getAutomationRunRepoId(entry)) &&
          (entry.executionTargetType !== 'ssh' || entry.executionTargetId === scope.targetId)
      )
      .map((entry) => entry.id)
  ])
  const runIds = new Set((manifest.payload.dormantState?.automationRuns ?? []).map((run) => run.id))
  state.automations = state.automations.filter((entry) => !automationIds.has(entry.id))
  state.automationRuns = state.automationRuns.filter(
    (run) => !runIds.has(run.id) && !automationIds.has(run.automationId)
  )
  if (state.automationRunArchives) {
    state.automationRunArchives = state.automationRunArchives.filter(
      (entry) => !automationIds.has(entry.automationId)
    )
  }
}
