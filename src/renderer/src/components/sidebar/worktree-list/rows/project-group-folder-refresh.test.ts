import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'

const toastSuccess = vi.fn()
const toastError = vi.fn()
const toastInfo = vi.fn()
const toastWarning = vi.fn()

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
    info: (...args: unknown[]) => toastInfo(...args),
    warning: (...args: unknown[]) => toastWarning(...args)
  }
}))

import { refreshFolderProjectGroup } from './project-group-folder-refresh'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('refreshFolderProjectGroup', () => {
  it('accepts git_repo scan results and imports newly found nested repos', async () => {
    const group: ProjectGroup = {
      id: 'group-1',
      name: 'Root Group',
      parentPath: '/workspace/root',
      parentGroupId: null,
      createdFrom: 'folder-scan',
      tabOrder: 0,
      isCollapsed: false,
      color: null,
      createdAt: 1,
      updatedAt: 1
    }
    const existingRepo: Repo = {
      id: 'repo-existing',
      path: '/workspace/root/tools',
      displayName: 'tools',
      badgeColor: '#000000',
      addedAt: 1,
      kind: 'git',
      projectGroupId: 'group-1'
    }
    const newRepo: Repo = {
      id: 'repo-new',
      path: '/workspace/root/docs/spec',
      displayName: 'spec',
      badgeColor: '#000000',
      addedAt: 2,
      kind: 'git'
    }
    const repos: Repo[] = [existingRepo]

    const scanNestedRepos = vi.fn().mockResolvedValue({
      selectedPath: '/workspace/root',
      selectedPathKind: 'git_repo',
      repos: [
        { path: '/workspace/root/tools', displayName: 'tools', depth: 1 },
        { path: '/workspace/root/docs/spec', displayName: 'spec', depth: 2 }
      ],
      truncated: false,
      timedOut: false,
      stopped: false,
      durationMs: 10,
      maxDepth: 3,
      maxRepos: 100,
      timeoutMs: 15_000
    })
    const importNestedRepos = vi.fn().mockImplementation(async () => {
      repos.push(newRepo)
      return {
        projects: [{ path: newRepo.path, projectId: newRepo.id, status: 'imported' as const }],
        importedCount: 1,
        alreadyKnownCount: 0,
        failedCount: 0
      }
    })
    const moveProjectToGroup = vi.fn().mockResolvedValue(true)

    await refreshFolderProjectGroup(group, {
      scanNestedRepos,
      importNestedRepos,
      moveProjectToGroup,
      getRepos: () => repos,
      getProjectGroups: () => [group]
    })

    expect(toastError).not.toHaveBeenCalled()
    expect(importNestedRepos).toHaveBeenCalledWith(
      expect.objectContaining({
        parentPath: '/workspace/root',
        projectPaths: ['/workspace/root/docs/spec'],
        mode: 'separate'
      })
    )
    expect(moveProjectToGroup).toHaveBeenCalledWith(newRepo, 'group-1', undefined, {
      errorFeedback: 'silent'
    })
    expect(toastSuccess).toHaveBeenCalledTimes(1)
  })
})
