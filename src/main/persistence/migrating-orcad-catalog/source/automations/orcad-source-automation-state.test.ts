import { describe, expect, it } from 'vitest'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../../../shared/automations/history/automation-run'
import type { OrcadMigrationCatalogPayload } from '../../../../../shared/orcad-migration/orcad-migration-manifest'
import type { PersistedState } from '../../../../../shared/orca-profiles/persisted-state-types'
import { getDefaultPersistedState } from '../../../../../shared/orca-profiles/constants'
import { collectOrcadMigrationSourceAutomationState } from './orcad-source-automation-state'

const automation: Automation = {
  id: 'a-1',
  name: 'Nightly',
  prompt: 'Run the nightly sweep',
  precheck: null,
  agentId: 'claude',
  runContext: null,
  projectId: 'repo-1',
  executionTargetType: 'local',
  executionTargetId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceMode: 'new_per_run',
  workspaceId: null,
  baseBranch: null,
  reuseSession: false,
  timezone: 'UTC',
  rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
  dtstart: 1,
  enabled: true,
  nextRunAt: 2,
  missedRunPolicy: 'run_once_within_grace',
  missedRunGraceMinutes: 720,
  createdAt: 1,
  updatedAt: 1
}

const run = (id: string, status: AutomationRun['status']): AutomationRun => ({
  id,
  automationId: 'a-1',
  title: 'Nightly',
  scheduledFor: 10,
  status,
  trigger: 'scheduled',
  workspaceId: null,
  sessionKind: 'terminal',
  chatSessionId: null,
  terminalSessionId: null,
  terminalPaneKey: null,
  terminalPtyId: null,
  outputSnapshot: null,
  precheckResult: null,
  usage: null,
  error: null,
  startedAt: 10,
  dispatchedAt: 10,
  createdAt: 10
})

const catalog: OrcadMigrationCatalogPayload = {
  repositories: [
    {
      id: 'repo-1',
      path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo',
      displayName: 'repo',
      badgeColor: '#000',
      addedAt: 0
    }
  ],
  projectGroups: [],
  folderWorkspaces: []
}

function inspect(runs: AutomationRun[]) {
  const state: PersistedState = {
    ...getDefaultPersistedState('/home/dev'),
    automations: [automation],
    automationRuns: runs
  }
  return collectOrcadMigrationSourceAutomationState(
    state,
    {
      kind: 'local-wsl',
      distro: 'Ubuntu',
      scopeRepoIds: ['repo-1'],
      scopeFolderWorkspaceIds: [],
      generation: 1
    },
    catalog
  )
}

describe('a WSL move of an automation with a run in flight', () => {
  it('names the unfinished runs and the counts they hold back, so the move waits instead of refusing', () => {
    const inspected = inspect([run('run-done', 'completed'), run('run-live', 'dispatched')])
    expect(inspected.automations).toEqual([])
    expect(inspected.blockedAutomationCount).toBe(1)
    expect(inspected.blockedRunCount).toBe(2)
    expect(inspected.inFlight).toEqual({ automations: 1, runs: 2, runIds: ['run-live'] })
  })

  it('holds nothing back once every run is final', () => {
    const inspected = inspect([run('run-done', 'completed')])
    expect(inspected.automations).toHaveLength(1)
    expect(inspected.inFlight).toEqual({ automations: 0, runs: 0, runIds: [] })
  })
})
