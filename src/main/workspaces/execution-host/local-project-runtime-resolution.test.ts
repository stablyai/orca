import { afterEach, describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  resolveLocalLaunchScopeRuntime,
  resolvePlainTerminalPtyOptions,
  type LaunchScopeRuntimeStore
} from './local-project-runtime-resolution'

const originalPlatform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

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

function makeFolder(folderPath: string, overrides: Partial<FolderWorkspace> = {}): FolderWorkspace {
  return {
    id: overrides.id ?? 'fw-1',
    projectGroupId: overrides.projectGroupId ?? 'group-1',
    name: overrides.name ?? 'monorepo',
    folderPath,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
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

function makeStore(args: {
  folder: FolderWorkspace
  repos: Repo[]
  localWindowsRuntimeDefault?: { kind: 'windows-host' } | { kind: 'wsl'; distro: string | null }
  terminalWindowsShell?: string
}): LaunchScopeRuntimeStore {
  return {
    getSettings: () => ({
      localWindowsRuntimeDefault: args.localWindowsRuntimeDefault ?? { kind: 'windows-host' },
      terminalWindowsShell: args.terminalWindowsShell ?? 'powershell.exe'
    }),
    getProjects: () => [],
    getRepos: () => args.repos,
    getRepo: (repoId: string) => args.repos.find((repo) => repo.id === repoId),
    getFolderWorkspaces: () => [args.folder],
    getProjectGroups: () => [makeGroup(args.folder.projectGroupId)]
  }
}

describe('resolveLocalLaunchScopeRuntime for multi-repo folder workspaces on Windows', () => {
  it('resolves WSL runtime from a WSL UNC path even when multiple repos belong to the folder', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const folderPath = '//wsl$/Ubuntu/home/dev/mono'
    const folder = makeFolder(folderPath)
    const repos = [
      makeRepo('repo-a', '//wsl$/Ubuntu/home/dev/mono/packages/a'),
      makeRepo('repo-b', '//wsl$/Ubuntu/home/dev/mono/packages/b')
    ]
    const store = makeStore({ folder, repos })
    const scope = {
      id: folderWorkspaceKey(folder.id),
      path: folderPath,
      connectionId: null,
      repo: null,
      folderWorkspace: folder
    }

    expect(resolveLocalLaunchScopeRuntime(store, scope)).toMatchObject({
      status: 'resolved',
      runtime: {
        kind: 'wsl',
        distro: 'Ubuntu',
        reason: 'project-override'
      }
    })
    expect(
      resolvePlainTerminalPtyOptions(
        store,
        { terminalWindowsShell: 'powershell.exe' },
        scope.id,
        undefined,
        scope
      )
    ).toEqual({
      shellOverride: 'wsl.exe',
      terminalWindowsWslDistro: 'Ubuntu'
    })
  })

  it('honors global localWindowsRuntimeDefault on a Windows-path multi-repo folder workspace', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const folderPath = 'C:\\dev\\mono'
    const folder = makeFolder(folderPath)
    const repos = [makeRepo('repo-a', 'C:\\dev\\mono\\a'), makeRepo('repo-b', 'C:\\dev\\mono\\b')]
    const store = makeStore({
      folder,
      repos,
      localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Debian' }
    })
    const scope = {
      id: folderWorkspaceKey(folder.id),
      path: folderPath,
      connectionId: null,
      repo: null,
      folderWorkspace: folder
    }

    expect(resolveLocalLaunchScopeRuntime(store, scope)).toMatchObject({
      status: 'resolved',
      runtime: {
        kind: 'wsl',
        distro: 'Debian',
        reason: 'global-default'
      }
    })
  })

  it('keeps SSH multi-repo folder workspaces free of local runtime inference', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const folder = makeFolder('/srv/mono', { connectionId: 'ssh-1', executionHostId: 'ssh:ssh-1' })
    const store = makeStore({
      folder,
      repos: [makeRepo('repo-a', '/srv/mono/a'), makeRepo('repo-b', '/srv/mono/b')].map((repo) => ({
        ...repo,
        connectionId: 'ssh-1',
        executionHostId: 'ssh:ssh-1' as const
      })),
      localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' }
    })

    expect(
      resolveLocalLaunchScopeRuntime(store, {
        id: folderWorkspaceKey(folder.id),
        path: folder.folderPath,
        connectionId: 'ssh-1',
        repo: null,
        folderWorkspace: folder
      })
    ).toBeUndefined()
  })
})
