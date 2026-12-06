import { describe, expect, it } from 'vitest'
import { useAppStore } from '../../../store/index'
import { makeFolderWorkspace } from '../../../store/folder-workspaces/folder-workspace.test-fixture'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  getLocalAgentPreflightContext,
  getLocalProjectExecutionRuntimeContext
} from './local-preflight-context'

function makeRepo(id: string, path: string, projectGroupId = 'group-1'): Repo {
  return {
    id,
    path,
    displayName: id,
    badgeColor: '#6366f1',
    addedAt: 0,
    projectGroupId
  }
}

function makeGroup(id = 'group-1'): ProjectGroup {
  return {
    id,
    name: 'group',
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 0,
    updatedAt: 0
  }
}

describe('local preflight context for multi-repo folder workspaces on Windows', () => {
  it('resolves WSL runtime and wslDistro from a //wsl$/ path multi-repo folder', () => {
    const folder = makeFolderWorkspace({
      id: 'fw-wsl',
      folderPath: '//wsl$/Ubuntu/home/dev/mono',
      projectGroupId: 'group-1'
    })
    const worktreeId = folderWorkspaceKey(folder.id)
    const state = {
      ...useAppStore.getState(),
      activeRepoId: null,
      activeWorktreeId: worktreeId,
      projects: [],
      repos: [
        makeRepo('repo-a', '//wsl$/Ubuntu/home/dev/mono/a'),
        makeRepo('repo-b', '//wsl$/Ubuntu/home/dev/mono/b')
      ],
      worktreesByRepo: {},
      folderWorkspaces: [folder],
      projectGroups: [makeGroup()],
      settings: createGlobalSettingsFixture({
        localWindowsRuntimeDefault: { kind: 'windows-host' }
      })
    }

    expect(
      getLocalProjectExecutionRuntimeContext(state, worktreeId, 'win32', {
        wslAvailable: true,
        availableWslDistros: ['Ubuntu']
      })
    ).toMatchObject({
      status: 'resolved',
      runtime: { kind: 'wsl', distro: 'Ubuntu', reason: 'project-override' }
    })

    expect(
      getLocalAgentPreflightContext(state, 'win32', {
        wslAvailable: true,
        availableWslDistros: ['Ubuntu']
      })
    ).toMatchObject({
      wslDistro: 'Ubuntu',
      projectRuntime: {
        status: 'resolved',
        runtime: { kind: 'wsl', distro: 'Ubuntu' }
      }
    })
  })

  it('honors global localWindowsRuntimeDefault on a Windows-path multi-repo folder', () => {
    const folder = makeFolderWorkspace({
      id: 'fw-win',
      folderPath: 'C:\\dev\\mono',
      projectGroupId: 'group-1'
    })
    const worktreeId = folderWorkspaceKey(folder.id)
    const state = {
      ...useAppStore.getState(),
      activeRepoId: null,
      activeWorktreeId: worktreeId,
      projects: [],
      repos: [makeRepo('repo-a', 'C:\\dev\\mono\\a'), makeRepo('repo-b', 'C:\\dev\\mono\\b')],
      worktreesByRepo: {},
      folderWorkspaces: [folder],
      projectGroups: [makeGroup()],
      settings: createGlobalSettingsFixture({
        localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' }
      })
    }

    expect(
      getLocalProjectExecutionRuntimeContext(state, worktreeId, 'win32', {
        wslAvailable: true,
        availableWslDistros: ['Ubuntu']
      })
    ).toMatchObject({
      status: 'resolved',
      runtime: { kind: 'wsl', distro: 'Ubuntu', reason: 'global-default' }
    })
  })

  it('returns undefined for remote SSH multi-repo folder workspaces', () => {
    const folder = makeFolderWorkspace({
      id: 'fw-ssh',
      folderPath: '/srv/mono',
      projectGroupId: 'group-1',
      connectionId: 'ssh-1',
      executionHostId: 'ssh:ssh-1'
    })
    const worktreeId = folderWorkspaceKey(folder.id)
    const state = {
      ...useAppStore.getState(),
      activeRepoId: null,
      activeWorktreeId: worktreeId,
      projects: [],
      repos: [
        {
          ...makeRepo('repo-a', '/srv/mono/a'),
          connectionId: 'ssh-1',
          executionHostId: 'ssh:ssh-1' as const
        },
        {
          ...makeRepo('repo-b', '/srv/mono/b'),
          connectionId: 'ssh-1',
          executionHostId: 'ssh:ssh-1' as const
        }
      ],
      worktreesByRepo: {},
      folderWorkspaces: [folder],
      projectGroups: [makeGroup()],
      settings: createGlobalSettingsFixture({
        localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' }
      })
    }

    expect(
      getLocalProjectExecutionRuntimeContext(state, worktreeId, 'win32', {
        wslAvailable: true,
        availableWslDistros: ['Ubuntu']
      })
    ).toBeUndefined()
  })
})
