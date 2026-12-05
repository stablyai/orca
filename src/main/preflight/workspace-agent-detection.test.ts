import { afterEach, describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import type { Repo } from '../../shared/repository/repo-types'
import {
  resolveWorkspaceAgentDetectionHost,
  type WorkspaceAgentDetectionStore
} from './workspace-agent-detection'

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
}): WorkspaceAgentDetectionStore {
  return {
    getSettings: () => ({
      localWindowsRuntimeDefault: args.localWindowsRuntimeDefault ?? { kind: 'windows-host' }
    }),
    getProjects: () => [],
    getRepos: () => args.repos,
    getRepo: (repoId: string) => args.repos.find((repo) => repo.id === repoId),
    getFolderWorkspaces: () => [args.folder],
    getProjectGroups: () => [makeGroup(args.folder.projectGroupId)]
  }
}

describe('resolveWorkspaceAgentDetectionHost for multi-repo folder workspaces', () => {
  it('resolves the WSL distro from \\\\wsl.localhost multi-repo folder paths on Windows', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const folder = makeFolder('\\\\wsl.localhost\\Ubuntu\\home\\dev\\mono')
    const store = makeStore({
      folder,
      repos: [
        makeRepo('repo-a', '\\\\wsl.localhost\\Ubuntu\\home\\dev\\mono\\a'),
        makeRepo('repo-b', '\\\\wsl.localhost\\Ubuntu\\home\\dev\\mono\\b')
      ]
    })

    expect(
      resolveWorkspaceAgentDetectionHost(store, { kind: 'folder', folderWorkspaceId: folder.id })
    ).toMatchObject({
      kind: 'local',
      context: {
        projectRuntime: {
          status: 'resolved',
          runtime: { kind: 'wsl', distro: 'Ubuntu' }
        }
      }
    })
  })

  it('uses global localWindowsRuntimeDefault for multi-repo Windows-path folders', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const folder = makeFolder('C:\\dev\\mono')
    const store = makeStore({
      folder,
      repos: [makeRepo('repo-a', 'C:\\dev\\mono\\a'), makeRepo('repo-b', 'C:\\dev\\mono\\b')],
      localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu-24.04' }
    })

    expect(
      resolveWorkspaceAgentDetectionHost(store, { kind: 'folder', folderWorkspaceId: folder.id })
    ).toMatchObject({
      kind: 'local',
      context: {
        projectRuntime: {
          status: 'resolved',
          runtime: { kind: 'wsl', distro: 'Ubuntu-24.04', reason: 'global-default' }
        }
      }
    })
  })
})
