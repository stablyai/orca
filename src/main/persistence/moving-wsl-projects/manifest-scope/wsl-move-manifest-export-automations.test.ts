import { describe, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  emptyDormantPayload,
  type OrcadMigrationSourceDormantInspection
} from '../../migrating-orcad-catalog/source/dormancy/orcad-source-dormant-state'
import { exportWslMoveManifest } from './wsl-move-manifest-export'

const repo: Repo = {
  id: 'repo-1',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo',
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0
}

function exported(counts: { automation: number; run: number }, inFlightRunIds: string[]) {
  const blockedCounts: OrcadMigrationSourceDormantInspection['blockedCounts'] = {
    'worktree-metadata': 0,
    'worktree-lineage': 0,
    'workspace-lineage': 0,
    'workspace-session': 0,
    automation: counts.automation,
    'automation-run': counts.run,
    'sparse-preset': 0,
    'retired-worktree-name': 0,
    'mobile-tab-selection': 0,
    'ui-routing': 0,
    'saved-port-forward': 0
  }
  const inspection: OrcadMigrationSourceDormantInspection = {
    payload: emptyDormantPayload(),
    blockedCounts,
    blockedSessionItems: [],
    runningAutomationItems: [],
    inFlightAutomations: {
      automations: inFlightRunIds.length > 0 ? 1 : 0,
      runs: inFlightRunIds.length > 0 ? 2 : 0,
      runIds: inFlightRunIds
    },
    leftBehindItems: [],
    automationsEnabledAtSource: []
  }
  return exportWslMoveManifest(
    {
      getRepos: () => [repo],
      getSettings: () => getDefaultSettings('/home/dev'),
      getFolderWorkspaces: () => [],
      getProjectGroups: () => [],
      inspectOrcadMigrationSourceDormantState: () => inspection
    },
    {
      migrationId: 'm1',
      now: () => new Date(0),
      distro: 'Ubuntu',
      destinationEnvironmentId: 'wsl:Ubuntu',
      generation: 1,
      repoIds: ['repo-1'],
      folderWorkspaceIds: []
    }
  )
}

describe('a WSL move export with an automation run in flight', () => {
  it('waits on the run instead of refusing for the automation it holds back', () => {
    const result = exported({ automation: 1, run: 2 }, ['run-live'])
    expect(result.blockers).toEqual([])
    expect(result.inFlightAutomationRunIds).toEqual(['run-live'])
  })

  it('still refuses an automation that can never move', () => {
    const result = exported({ automation: 2, run: 3 }, ['run-live'])
    expect(result.blockers).toEqual([
      "1 automations can't move with this project yet.",
      "1 automation run history can't move with this project yet."
    ])
  })
})
