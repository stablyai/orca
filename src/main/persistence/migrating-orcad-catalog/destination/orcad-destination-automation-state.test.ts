import { describe, expect, it, vi } from 'vitest'
import type {
  AutomationRun,
  AutomationRunStatus
} from '../../../../shared/automations/history/automation-run'
import {
  MAX_AUTOMATION_RUNS_PER_AUTOMATION,
  MAX_SKIPPED_PRECHECK_RUNS_PER_AUTOMATION
} from '../../../../shared/automations/history/automation-run-retention'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { prepareOrcadMigrationAutomationState } from './orcad-destination-automation-state'

function makeRuns(prefix: string, status: AutomationRunStatus, count: number): AutomationRun[] {
  return Array.from(
    { length: count },
    (_, i) =>
      ({
        id: `${prefix}-${i}`,
        automationId: 'auto-1',
        status,
        createdAt: i,
        scheduledFor: i
      }) as AutomationRun
  )
}

// Why: these pull in the whole launch/session catalog; capacity checking needs none of it.
vi.mock('../../restoring-sessions/saved-local-terminal-ids', () => ({
  decodeSavedLocalAutomationRun: (run: unknown) => run
}))
vi.mock('../../../../shared/automations/launch/automation-launch-setup', () => ({
  automationCanonicalDefinition: (entry: unknown) => entry
}))
vi.mock('../../scheduling-automations/automation-zone-reseed', () => ({
  reseedOffZoneNextRuns: (automations: unknown[]) => ({ automations })
}))

const state = { automations: [{ id: 'auto-1' }], automationRuns: [] } as unknown as PersistedState

describe('prepareOrcadMigrationAutomationState run capacity', () => {
  it('accepts a full retained history including the skipped_precheck allowance', () => {
    const runs = [
      ...makeRuns('real', 'completed', MAX_AUTOMATION_RUNS_PER_AUTOMATION),
      ...makeRuns('skip', 'skipped_precheck', MAX_SKIPPED_PRECHECK_RUNS_PER_AUTOMATION)
    ]
    expect(() => prepareOrcadMigrationAutomationState([], runs, state)).not.toThrow()
  })

  it('still rejects more completed runs than retention keeps', () => {
    const runs = makeRuns('real', 'completed', MAX_AUTOMATION_RUNS_PER_AUTOMATION + 1)
    expect(() => prepareOrcadMigrationAutomationState([], runs, state)).toThrow(
      'orcad_migration_dormant_automation_run_capacity:auto-1'
    )
  })
})
