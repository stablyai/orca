import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { projectGroupHookTrustKey } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { FolderScanGroupMigrationState } from './folder-scan-group-project-migration'
import {
  autoMigrateHookFreeFolderScanGroups,
  upgradeFolderScanGroupToMultiRepoProject
} from './folder-scan-group-project-migration'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

function buildBaseState(
  overrides: Partial<FolderScanGroupMigrationState> = {}
): FolderScanGroupMigrationState {
  return {
    repos: [],
    projects: [],
    projectHostSetups: [],
    projectGroups: [],
    folderWorkspaces: [],
    worktreeMeta: {},
    ...overrides
  }
}

describe('folder-scan ProjectGroup migration to Multi-Repo Project', () => {
  it('auto-migrates hook-free folder-scan groups, preserves manual groups, and skips groups with custom hooks', () => {
    const cleanRoot = makeTempDir('orca-mig-clean-')
    const yamlHookRoot = makeTempDir('orca-mig-yaml-')
    const hookedGroup = {
      id: 'grp-yaml-hook',
      name: 'Legacy Hooked',
      parentPath: yamlHookRoot,
      parentGroupId: null,
      createdFrom: 'folder-scan' as const,
      tabOrder: 2,
      isCollapsed: false,
      color: null,
      createdAt: 1,
      updatedAt: 1
    }

    const state = buildBaseState({
      ui: {
        trustedOrcaHooks: {
          [projectGroupHookTrustKey(hookedGroup)]: {
            setup: { contentHash: 'abc123', approvedAt: 1 }
          }
        }
      },
      projectGroups: [
        {
          id: 'grp-clean',
          name: 'Acme Platform',
          parentPath: cleanRoot,
          parentGroupId: null,
          createdFrom: 'folder-scan',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 1,
          updatedAt: 1
        },
        {
          id: 'grp-manual',
          name: 'Frontend Experiments',
          parentPath: null,
          parentGroupId: null,
          createdFrom: 'manual',
          tabOrder: 1,
          isCollapsed: false,
          color: null,
          createdAt: 1,
          updatedAt: 1
        },
        {
          id: 'grp-yaml-hook',
          name: 'Legacy Hooked',
          parentPath: yamlHookRoot,
          parentGroupId: null,
          createdFrom: 'folder-scan',
          tabOrder: 2,
          isCollapsed: false,
          color: null,
          createdAt: 1,
          updatedAt: 1
        }
      ],
      repos: [
        {
          id: 'repo-api',
          path: path.join(cleanRoot, 'api'),
          displayName: 'api',
          badgeColor: '#6366f1',
          addedAt: 1,
          kind: 'git',
          projectGroupId: 'grp-clean'
        },
        {
          id: 'repo-web',
          path: path.join(cleanRoot, 'web'),
          displayName: 'web',
          badgeColor: '#6366f1',
          addedAt: 1,
          kind: 'git',
          projectGroupId: 'grp-clean'
        },
        {
          id: 'repo-legacy',
          path: path.join(yamlHookRoot, 'svc'),
          displayName: 'svc',
          badgeColor: '#6366f1',
          addedAt: 1,
          kind: 'git',
          projectGroupId: 'grp-yaml-hook'
        }
      ],
      folderWorkspaces: [
        {
          id: 'fw-1',
          projectGroupId: 'grp-clean',
          name: 'Parent session',
          folderPath: cleanRoot,
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 1,
          createdAt: 1,
          updatedAt: 1
        }
      ]
    })

    const changed = autoMigrateHookFreeFolderScanGroups(state)
    expect(changed).toBe(true)

    // Hook-free folder-scan group was converted and removed; manual & hooked groups remain.
    expect(state.projectGroups?.map((g) => g.id)).toEqual(['grp-manual', 'grp-yaml-hook'])
    // Plain-folder anchor repo + Multi-Repo Project created with folder anchor + 2 git members.
    const anchorRepo = state.repos.find((r) => r.path === cleanRoot)
    expect(anchorRepo?.kind).toBe('folder')
    expect(state.projects).toHaveLength(1)
    expect(state.projects?.[0]?.id).toBe(`repo:${anchorRepo?.id}`)
    expect(state.projectHostSetups?.[0]?.id).toBe(anchorRepo?.id)
    expect(state.projects?.[0]?.members?.map((m) => m.displayName)).toEqual([
      'Acme Platform',
      'api',
      'web'
    ])
    // Existing FolderWorkspace migrated into native worktreeMeta under anchorRepo without data loss.
    expect(state.folderWorkspaces).toHaveLength(0)
    const migratedWorktreeMeta = Object.values(state.worktreeMeta ?? {}).find(
      (meta) => meta.displayName === 'Parent session'
    )
    expect(migratedWorktreeMeta?.displayName).toBe('Parent session')
    expect(migratedWorktreeMeta?.projectId).toBe(state.projects?.[0]?.id)
    // Original child repos are preserved (ungrouped, never deleted).
    expect(state.repos.find((r) => r.id === 'repo-api')?.projectGroupId).toBeNull()
    expect(state.repos.find((r) => r.id === 'repo-web')?.projectGroupId).toBeNull()

    // Idempotent on second run.
    expect(autoMigrateHookFreeFolderScanGroups(state)).toBe(false)

    // Explicit 1-click upgrade converts the hooked group too.
    const manualUpgrade = upgradeFolderScanGroupToMultiRepoProject(state, 'grp-yaml-hook', {
      allowCustomHooks: true
    })
    expect(manualUpgrade.upgraded).toBe(true)
    expect(state.projectGroups?.map((g) => g.id)).toEqual(['grp-manual'])
  })

  it('returns migrated worktree id pairs and preserves same-id remote host twins', () => {
    const root = makeTempDir('orca-mig-twin-')
    const workspaceUuid = '11111111-2222-4333-8444-555555555555'
    const oldKey = `folder:${workspaceUuid}`
    const state = buildBaseState({
      projectGroups: [
        {
          id: 'grp-twin',
          name: 'Remote Twin',
          parentPath: '/remote/root',
          parentGroupId: null,
          connectionId: 'box',
          executionHostId: 'ssh:box',
          createdFrom: 'folder-scan',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 1,
          updatedAt: 1
        },
        {
          id: 'grp-twin',
          name: 'Local Twin',
          parentPath: root,
          parentGroupId: null,
          createdFrom: 'folder-scan',
          tabOrder: 1,
          isCollapsed: false,
          color: null,
          createdAt: 1,
          updatedAt: 1
        }
      ],
      repos: [
        {
          id: 'repo-local',
          path: path.join(root, 'api'),
          displayName: 'api',
          badgeColor: '#6366f1',
          addedAt: 1,
          kind: 'git',
          projectGroupId: 'grp-twin'
        },
        {
          id: 'repo-remote',
          path: '/remote/root/api',
          displayName: 'api',
          badgeColor: '#6366f1',
          addedAt: 1,
          kind: 'git',
          connectionId: 'box',
          executionHostId: 'ssh:box',
          projectGroupId: 'grp-twin'
        }
      ],
      folderWorkspaces: [
        {
          id: workspaceUuid,
          projectGroupId: 'grp-twin',
          name: 'Local chat',
          folderPath: root,
          executionHostId: 'local',
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 1,
          createdAt: 1,
          updatedAt: 1
        },
        {
          id: workspaceUuid,
          projectGroupId: 'grp-twin',
          name: 'Remote chat',
          folderPath: '/remote/root',
          connectionId: 'box',
          executionHostId: 'ssh:box',
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 1,
          createdAt: 1,
          updatedAt: 1
        }
      ],
      workspaceSession: {
        activeRepoId: null,
        activeWorktreeId: oldKey,
        activeWorkspaceKey: oldKey,
        activeTabId: null,
        tabsByWorktree: {},
        terminalLayoutsByTabId: {}
      },
      workspaceSessionsByHostId: {
        'ssh:box': {
          activeRepoId: null,
          activeWorktreeId: oldKey,
          activeWorkspaceKey: oldKey,
          activeTabId: null,
          tabsByWorktree: {},
          terminalLayoutsByTabId: {}
        }
      }
    })

    const result = upgradeFolderScanGroupToMultiRepoProject(state, 'grp-twin', {
      allowCustomHooks: true
    })
    const expectedNewId = `${result.repoId}::${root}::workspace:${workspaceUuid}`

    expect(result.upgraded).toBe(true)
    expect(result.migratedWorktreeIds).toEqual([[oldKey, expectedNewId]])
    expect(state.workspaceSession?.activeWorktreeId).toBe(expectedNewId)
    expect(state.workspaceSession?.activeWorkspaceKey).toBe(`worktree:${expectedNewId}`)
    expect(state.workspaceSessionsByHostId?.['ssh:box']?.activeWorktreeId).toBe(oldKey)
    expect(state.workspaceSessionsByHostId?.['ssh:box']?.activeWorkspaceKey).toBe(oldKey)
    expect(state.folderWorkspaces?.map((w) => [w.id, w.executionHostId])).toEqual([
      [workspaceUuid, 'ssh:box']
    ])
    expect(state.projectGroups?.map((g) => [g.id, g.executionHostId])).toEqual([
      ['grp-twin', 'ssh:box']
    ])
    expect(state.repos.find((r) => r.id === 'repo-remote')?.projectGroupId).toBe('grp-twin')
  })
})
