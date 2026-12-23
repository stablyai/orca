import { describe, expect, it, vi } from 'vitest'
import type { Project, ProjectHostSetup } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { RepoUpdatePersistenceOperations } from './repo-update-operations'

describe('repo update persistence', () => {
  it('lists a Folder repo that becomes Git as a Git member of its projects', () => {
    const repo: Repo = {
      id: 'notes',
      path: '/projects/notes',
      displayName: 'notes',
      badgeColor: '#000000',
      addedAt: 0,
      kind: 'folder'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id and members are read here.
    const project = {
      id: 'repo:notes',
      configUpdatedAt: 5,
      members: [
        { id: 'member_notes', displayName: 'notes', kind: 'folder', repoId: 'notes' },
        { id: 'member_docs', displayName: 'docs', kind: 'folder', sourcePath: '/projects/docs' }
      ]
    } as unknown as Project
    const operations = new RepoUpdatePersistenceOperations({
      state: { repos: [repo], projectGroups: [], worktreeMeta: {}, projects: [project] },
      bumpLocalWorktreeScanGeneration: vi.fn(),
      syncProjectHostSetupCompatibilityState: vi.fn(),
      scheduleSave: vi.fn(),
      hydrateRepo: (row) => row
    })

    operations.updateRepo(repo, { kind: 'git' })

    expect(project.members?.map((member) => member.kind)).toEqual(['git', 'folder'])
    expect(project.configUpdatedAt).toBeGreaterThan(5)
  })

  it('leaves a member of a project on another host alone when the repo id is shared', () => {
    const local: Repo = {
      id: 'notes',
      path: '/projects/notes',
      displayName: 'notes',
      badgeColor: '#000000',
      addedAt: 0,
      kind: 'folder'
    }
    const remote: Repo = { ...local, path: '/srv/notes', executionHostId: 'ssh:box' }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id and members are read here.
    const project = {
      id: 'repo:site',
      members: [{ id: 'member_notes', displayName: 'notes', kind: 'folder', repoId: 'notes' }]
    } as unknown as Project
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only projectId and hostId are read here.
    const setup = { projectId: 'repo:site', hostId: 'ssh:box' } as unknown as ProjectHostSetup
    const operations = new RepoUpdatePersistenceOperations({
      state: {
        repos: [local, remote],
        projectGroups: [],
        worktreeMeta: {},
        projects: [project],
        projectHostSetups: [setup]
      },
      bumpLocalWorktreeScanGeneration: vi.fn(),
      syncProjectHostSetupCompatibilityState: vi.fn(),
      scheduleSave: vi.fn(),
      hydrateRepo: (row) => row
    })

    operations.updateRepo(local, { kind: 'git' })
    expect(project.members?.[0]?.kind).toBe('folder')

    operations.updateRepo(remote, { kind: 'git' })
    expect(project.members?.[0]?.kind).toBe('git')
  })
})
