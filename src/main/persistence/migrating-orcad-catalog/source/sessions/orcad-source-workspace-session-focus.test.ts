import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../../../shared/orca-profiles/persisted-state-types'
import type {
  OrcadMigrationCatalogPayload,
  OrcadMigrationSshManifestSource
} from '../../../../../shared/orcad-migration/orcad-migration-manifest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { worktreeWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { collectOrcadMigrationSourceWorkspaceSession } from './orcad-source-workspace-session'

const TARGET_ID = 'box-1'
const SSH_HOST = toSshExecutionHostId(TARGET_ID)
const SSH_REPO: Repo = {
  id: 'repo-ssh',
  path: '/remote/repo-ssh',
  displayName: 'repo-ssh',
  badgeColor: '#60a5fa',
  addedAt: 1_700_000_000_000,
  connectionId: TARGET_ID,
  executionHostId: SSH_HOST
}
const WT_1 = 'repo-ssh::/remote/repo-ssh/wt-1'
const WT_2 = 'repo-ssh::/remote/repo-ssh/wt-2'

function makeTab(id: string, worktreeId: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId,
    title: id,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1_700_000_000_000
  }
}

const SOURCE: OrcadMigrationSshManifestSource = {
  sshTargetId: TARGET_ID,
  sshTargetGeneration: 1,
  targetLabel: 'box-1'
}

const CATALOG: OrcadMigrationCatalogPayload = {
  repositories: [SSH_REPO],
  projectGroups: [],
  folderWorkspaces: []
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'collectOrcadMigrationSourceWorkspaceSession main-owned local focus',
  () => {
    it('projects migrated SSH host focus from local partition when local matches the migrated host, even when SSH partition focus is null or stale', () => {
      const base = getDefaultPersistedState('/home/test')
      const state = {
        ...base,
        repos: [SSH_REPO],
        workspaceSession: {
          ...getDefaultWorkspaceSession(),
          activeRepoId: SSH_REPO.id,
          activeWorktreeId: `${SSH_HOST}|${WT_2}`,
          activeWorkspaceKey: worktreeWorkspaceKey(WT_2),
          activeWorkspaceExecutionHostId: SSH_HOST,
          activeTabId: 'tab-2'
        },
        workspaceSessionsByHostId: {
          [SSH_HOST]: {
            ...getDefaultWorkspaceSession(),
            // Stale focus from an earlier workspace/tab on the SSH partition must not win over local.
            activeRepoId: SSH_REPO.id,
            activeWorktreeId: WT_1,
            activeWorkspaceKey: worktreeWorkspaceKey(WT_1),
            activeWorkspaceExecutionHostId: SSH_HOST,
            activeTabId: 'tab-1',
            tabsByWorktree: {
              [WT_1]: [makeTab('tab-1', WT_1)],
              [WT_2]: [makeTab('tab-2', WT_2)]
            }
          }
        }
      }

      const inspected = collectOrcadMigrationSourceWorkspaceSession(state, SOURCE, CATALOG)
      expect(inspected.blockedItems).toEqual([])
      expect(inspected.payload?.activeRepoId).toBe(SSH_REPO.id)
      expect(inspected.payload?.activeWorktreeId).toBe(WT_2)
      expect(inspected.payload?.activeWorkspaceKey).toBe(worktreeWorkspaceKey(WT_2))
      expect(inspected.payload?.activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)
      expect(inspected.payload?.activeTabId).toBe('tab-2')
    })

    it('projects focus from local when SSH partition focus is null (post-quit snapshot)', () => {
      const base = getDefaultPersistedState('/home/test')
      const state = {
        ...base,
        repos: [SSH_REPO],
        workspaceSession: {
          ...getDefaultWorkspaceSession(),
          activeRepoId: SSH_REPO.id,
          activeWorktreeId: WT_1,
          activeWorkspaceKey: worktreeWorkspaceKey(WT_1),
          activeWorkspaceExecutionHostId: SSH_HOST,
          activeTabId: 'tab-1'
        },
        workspaceSessionsByHostId: {
          [SSH_HOST]: {
            ...getDefaultWorkspaceSession(),
            activeRepoId: null,
            activeWorktreeId: null,
            activeTabId: null,
            tabsByWorktree: {
              [WT_1]: [makeTab('tab-1', WT_1)]
            }
          }
        }
      }

      const inspected = collectOrcadMigrationSourceWorkspaceSession(state, SOURCE, CATALOG)
      expect(inspected.blockedItems).toEqual([])
      expect(inspected.payload?.activeRepoId).toBe(SSH_REPO.id)
      expect(inspected.payload?.activeWorktreeId).toBe(WT_1)
      expect(inspected.payload?.activeWorkspaceKey).toBe(worktreeWorkspaceKey(WT_1))
      expect(inspected.payload?.activeWorkspaceExecutionHostId).toBe(LOCAL_EXECUTION_HOST_ID)
      expect(inspected.payload?.activeTabId).toBe('tab-1')
    })

    it('leaves migrated focus null when local is focused on another host even if SSH partition holds stale focus', () => {
      const base = getDefaultPersistedState('/home/test')
      const state: PersistedState = {
        ...base,
        repos: [SSH_REPO],
        workspaceSession: {
          ...getDefaultWorkspaceSession(),
          activeRepoId: 'repo-local',
          activeWorktreeId: 'repo-local::/local/wt',
          activeWorkspaceKey: worktreeWorkspaceKey('repo-local::/local/wt'),
          activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
          activeTabId: 'tab-local'
        },
        workspaceSessionsByHostId: {
          [SSH_HOST]: {
            ...getDefaultWorkspaceSession(),
            activeRepoId: SSH_REPO.id,
            activeWorktreeId: WT_1,
            activeWorkspaceKey: worktreeWorkspaceKey(WT_1),
            activeWorkspaceExecutionHostId: SSH_HOST,
            activeTabId: 'tab-1',
            tabsByWorktree: {
              [WT_1]: [makeTab('tab-1', WT_1)]
            }
          }
        }
      }

      const inspected = collectOrcadMigrationSourceWorkspaceSession(state, SOURCE, CATALOG)
      expect(inspected.blockedItems).toEqual([])
      expect(inspected.payload?.activeRepoId).toBeNull()
      expect(inspected.payload?.activeWorktreeId).toBeNull()
      expect(inspected.payload?.activeWorkspaceKey).toBeUndefined()
      expect(inspected.payload?.activeWorkspaceExecutionHostId).toBeUndefined()
      expect(inspected.payload?.activeTabId).toBeNull()
    })
  }
)
