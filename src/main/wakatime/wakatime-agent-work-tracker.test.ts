import { describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { Project } from '../../shared/project/project-types'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import type { Repo } from '../../shared/repository/repo-types'
import {
  resolveAgentWorktreeContext,
  type WakaTimeAgentWorkStore
} from './wakatime-agent-work-tracker'

function makeFolderWorkspace(
  overrides: Partial<FolderWorkspace> & Pick<FolderWorkspace, 'id' | 'name' | 'folderPath'>
): FolderWorkspace {
  return {
    projectGroupId: 'grp-1',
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

function makeProject(overrides: Partial<Project> & Pick<Project, 'id' | 'displayName'>): Project {
  return {
    badgeColor: '#000000',
    sourceRepoIds: [],
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

function makeRepo(overrides: Partial<Repo> & Pick<Repo, 'id' | 'displayName' | 'path'>): Repo {
  return {
    badgeColor: '#000000',
    addedAt: 0,
    ...overrides
  }
}

function makeStore(overrides?: {
  repos?: Repo[]
  folderWorkspaces?: FolderWorkspace[]
  projects?: Project[]
  projectGroups?: ProjectGroup[]
}): WakaTimeAgentWorkStore {
  return {
    getRepos: () => overrides?.repos ?? [],
    getFolderWorkspaces: () => overrides?.folderWorkspaces ?? [],
    getProjects: () => overrides?.projects ?? [],
    getProjectGroups: () => overrides?.projectGroups ?? []
  }
}

describe('resolveAgentWorktreeContext', () => {
  it('resolves multi-root folder workspaces to the owning project displayName', () => {
    const store = makeStore({
      projects: [makeProject({ id: 'proj-bidchex', displayName: 'BidChex Repos' })],
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'fw-1',
          projectId: 'proj-bidchex',
          name: 'task-auth',
          folderPath: 'I:/Repos/BidChex'
        })
      ]
    })

    expect(resolveAgentWorktreeContext(store, 'folder:fw-1')).toEqual({
      project: 'BidChex Repos',
      projectFolder: 'I:/Repos/BidChex',
      isRemote: false,
      environmentId: undefined
    })
  })

  it('unwraps worktree: keys and strips folder-workspace instance UUID suffixes', () => {
    const store = makeStore({
      repos: [makeRepo({ id: 'repo-1', displayName: 'BidChex Repos', path: 'I:/Repos/BidChex' })]
    })
    const instanceId =
      'worktree:repo-1::I:/Repos/BidChex::workspace:12345678-1234-1234-1234-1234567890ab'

    expect(resolveAgentWorktreeContext(store, instanceId)).toEqual({
      project: 'BidChex Repos',
      projectFolder: 'I:/Repos/BidChex',
      isRemote: false,
      environmentId: undefined
    })
  })

  it('unwraps host-qualified runtime identities for remote folder workspaces', () => {
    const store = makeStore({
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'fw-remote',
          name: 'BidChex Repos',
          folderPath: '/home/dev/bidchex',
          executionHostId: 'runtime:env-1'
        })
      ]
    })

    expect(resolveAgentWorktreeContext(store, 'runtime:env-1|folder:fw-remote')).toEqual({
      project: 'BidChex Repos',
      projectFolder: '/home/dev/bidchex',
      isRemote: true,
      environmentId: 'env-1'
    })
  })

  it('prefers the matching execution host when local and remote repos share the same id', () => {
    const store = makeStore({
      repos: [
        makeRepo({
          id: 'repo-shared',
          displayName: 'Local Copy',
          path: 'C:/src/app',
          executionHostId: 'local'
        }),
        makeRepo({
          id: 'repo-shared',
          displayName: 'Remote App',
          path: '/home/dev/app',
          executionHostId: 'runtime:env-1'
        })
      ]
    })

    expect(resolveAgentWorktreeContext(store, 'runtime:env-1|repo-shared::/home/dev/app')).toEqual({
      project: 'Remote App',
      projectFolder: '/home/dev/app',
      isRemote: true,
      environmentId: 'env-1'
    })
  })
})
