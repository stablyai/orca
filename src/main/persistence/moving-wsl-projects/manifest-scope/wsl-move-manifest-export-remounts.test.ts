import { expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import { emptyDormantPayload } from '../../migrating-orcad-catalog/source/dormancy/orcad-source-dormant-state'
import { exportWslMoveManifest } from './wsl-move-manifest-export'

const repo: Repo = {
  id: 'repo-1',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo',
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0
}
const worktreeId = `repo-1::${repo.path}\\stale`

function digest(tab: Partial<TerminalTab>): string {
  return exportWslMoveManifest(
    {
      getRepos: () => [repo],
      getSettings: () => getDefaultSettings('/home/dev'),
      getFolderWorkspaces: () => [],
      getProjectGroups: () => [],
      inspectOrcadMigrationSourceDormantState: () => ({
        payload: {
          ...emptyDormantPayload(),
          workspaceSession: {
            activeRepoId: null,
            activeWorktreeId: null,
            activeTabId: null,
            tabsByWorktree: {
              [worktreeId]: [
                {
                  id: 'tab-1',
                  ptyId: null,
                  worktreeId,
                  title: 'Terminal 1',
                  customTitle: null,
                  color: null,
                  sortOrder: 0,
                  createdAt: 1,
                  ...tab
                }
              ]
            },
            terminalLayoutsByTabId: {}
          }
        },
        blockedCounts: {
          'worktree-metadata': 0,
          'worktree-lineage': 0,
          'workspace-lineage': 0,
          'workspace-session': 0,
          automation: 0,
          'automation-run': 0,
          'sparse-preset': 0,
          'retired-worktree-name': 0,
          'mobile-tab-selection': 0,
          'ui-routing': 0,
          'saved-port-forward': 0
        },
        blockedSessionItems: [],
        runningAutomationItems: [],
        inFlightAutomations: { automations: 0, runs: 0, runIds: [] },
        leftBehindItems: [],
        automationsEnabledAtSource: []
      })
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
  ).manifest.manifestSha256
}

// Re-selecting a workspace whose sleep failed remounts its asleep tabs between a move's two exports.
it('signs the same scope after a tab remounts, and another one after a real tab change', () => {
  const before = digest({ generation: 1 })
  expect(digest({ generation: 2 })).toBe(before)
  expect(digest({ generation: 1, customTitle: 'renamed' })).not.toBe(before)
})
