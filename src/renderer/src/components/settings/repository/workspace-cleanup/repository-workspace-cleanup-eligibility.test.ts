import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { isRepoEligibleForWorkspaceCleanupSettings } from './repository-workspace-cleanup-eligibility'

describe('isRepoEligibleForWorkspaceCleanupSettings', () => {
  const folderRepo: Pick<Repo, 'id' | 'kind' | 'path' | 'connectionId' | 'executionHostId'> = {
    id: 'folder-1',
    kind: 'folder',
    path: '/projects/workspace-folder',
    connectionId: null
  }

  it('keeps cleanup settings visible when project.members has no Git members left but existing task workspaces still have Git members', () => {
    const eligible = isRepoEligibleForWorkspaceCleanupSettings({
      repo: folderRepo,
      project: {
        members: [
          {
            id: 'member-docs',
            kind: 'folder',
            displayName: 'docs',
            relativePath: 'docs',
            sourcePath: '/projects/workspace-folder/docs'
          }
        ]
      },
      repoWorktrees: [
        {
          isMainWorktree: true,
          hostId: LOCAL_EXECUTION_HOST_ID
        },
        {
          isMainWorktree: false,
          hostId: LOCAL_EXECUTION_HOST_ID,
          taskFolderRoot: '/workspaces/task-1',
          taskFolderMembers: [
            {
              memberId: 'member-a',
              kind: 'git',
              displayName: 'repo-a',
              repoId: 'repo-a',
              sourcePath: '/projects/workspace-folder/repo-a',
              checkoutPath: '/workspaces/task-1/repo-a',
              relativePath: 'repo-a',
              branch: 'feat/task-1'
            }
          ]
        }
      ]
    })

    expect(eligible).toBe(true)
  })

  it('hides cleanup settings for plain folder projects with no Git members and no Git task workspaces', () => {
    expect(
      isRepoEligibleForWorkspaceCleanupSettings({
        repo: folderRepo,
        project: { members: [] },
        repoWorktrees: [
          { isMainWorktree: true, hostId: LOCAL_EXECUTION_HOST_ID },
          { isMainWorktree: false, hostId: LOCAL_EXECUTION_HOST_ID }
        ]
      })
    ).toBe(false)
  })

  it('ignores Git task workspaces belonging to another execution host', () => {
    expect(
      isRepoEligibleForWorkspaceCleanupSettings({
        repo: folderRepo,
        project: { members: [] },
        repoWorktrees: [
          {
            isMainWorktree: false,
            hostId: 'ssh:remote-box',
            taskFolderRoot: '/remote/task-1',
            taskFolderMembers: [
              {
                memberId: 'member-a',
                kind: 'git',
                displayName: 'repo-a',
                repoId: 'repo-a',
                sourcePath: '/remote/repo-a',
                checkoutPath: '/remote/task-1/repo-a',
                relativePath: 'repo-a',
                branch: 'feat/task-1'
              }
            ]
          }
        ]
      })
    ).toBe(false)
  })
})
