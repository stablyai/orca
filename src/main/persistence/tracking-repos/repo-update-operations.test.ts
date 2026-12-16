import { describe, expect, it, vi } from 'vitest'
import type { Project } from '../../../shared/project/project-types'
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
})
