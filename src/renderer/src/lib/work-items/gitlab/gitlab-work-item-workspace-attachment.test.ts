import { describe, expect, it } from 'vitest'
import type { Worktree } from '../../../../../shared/worktree/types'
import { findGitLabWorkItemWorkspaceAttachment } from './gitlab-work-item-workspace-attachment'

function makeWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: 'repo-1::/tmp/wt-1',
    repoId: 'repo-1',
    displayName: 'wt-1',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 100,
    path: '/tmp/wt-1',
    head: 'abc',
    branch: 'feat/test',
    isBare: false,
    isMainWorktree: false,
    ...overrides
  }
}

describe('findGitLabWorkItemWorkspaceAttachment', () => {
  it('matches legacy and modern GitLab URLs regardless of /-/ or /work_items/', () => {
    const legacyAttached = makeWorktree({
      id: 'repo-1::/tmp/wt-legacy',
      displayName: 'issue-3',
      linkedItems: [
        {
          provider: 'gitlab',
          type: 'issue',
          number: 3,
          url: 'https://gitlab.example.com/group/sub/project/issues/3'
        }
      ]
    })
    const modernAttached = makeWorktree({
      id: 'repo-1::/tmp/wt-mr',
      displayName: 'mr-22',
      linkedItems: [
        {
          provider: 'gitlab',
          type: 'mr',
          number: 22,
          url: 'https://gitlab.example.com/group/sub/project/-/merge_requests/22'
        }
      ]
    })

    expect(
      findGitLabWorkItemWorkspaceAttachment([legacyAttached, modernAttached], {
        repoId: 'repo-1',
        type: 'issue',
        number: 3,
        url: 'https://gitlab.example.com/Group/Sub/Project/-/work_items/3'
      })?.id
    ).toBe('repo-1::/tmp/wt-legacy')

    expect(
      findGitLabWorkItemWorkspaceAttachment([legacyAttached, modernAttached], {
        repoId: 'repo-1',
        type: 'mr',
        number: 22,
        url: 'https://gitlab.example.com/group/sub/project/merge_requests/22'
      })?.id
    ).toBe('repo-1::/tmp/wt-mr')
  })

  it('matches bare linkedGitLabIssue / linkedGitLabMR within the same repo only', () => {
    const bareIssue = makeWorktree({
      id: 'repo-1::/tmp/wt-2',
      repoId: 'repo-1',
      linkedGitLabIssue: 2
    })
    const otherRepo = makeWorktree({
      id: 'repo-2::/tmp/wt-other',
      repoId: 'repo-2',
      linkedGitLabIssue: 2
    })

    expect(
      findGitLabWorkItemWorkspaceAttachment([otherRepo, bareIssue], {
        repoId: 'repo-1',
        type: 'issue',
        number: 2,
        url: 'https://gitlab.example.com/group/project/issues/2'
      })?.id
    ).toBe('repo-1::/tmp/wt-2')

    expect(
      findGitLabWorkItemWorkspaceAttachment([otherRepo], {
        repoId: 'repo-1',
        type: 'issue',
        number: 2,
        url: 'https://gitlab.example.com/group/project/issues/2'
      })
    ).toBeNull()
  })

  it('matches pre-fix legacy self-hosted issue attachments mislabeled as github and prefers clean gitlab links', () => {
    const mislabeled = makeWorktree({
      id: 'repo-1::/tmp/wt-mislabeled',
      lastActivityAt: 500,
      linkedItems: [
        {
          provider: 'github',
          type: 'issue',
          number: 3,
          url: 'https://gitlab.example.com/group/project/issues/3'
        }
      ]
    })
    expect(
      findGitLabWorkItemWorkspaceAttachment([mislabeled], {
        repoId: 'repo-1',
        type: 'issue',
        number: 3,
        url: 'https://gitlab.example.com/group/project/issues/3'
      })?.id
    ).toBe('repo-1::/tmp/wt-mislabeled')

    const cleanGitLab = makeWorktree({
      id: 'repo-1::/tmp/wt-clean',
      lastActivityAt: 100,
      linkedItems: [
        {
          provider: 'gitlab',
          type: 'issue',
          number: 3,
          url: 'https://gitlab.example.com/group/project/-/issues/3'
        }
      ]
    })
    expect(
      findGitLabWorkItemWorkspaceAttachment([mislabeled, cleanGitLab], {
        repoId: 'repo-1',
        type: 'issue',
        number: 3,
        url: 'https://gitlab.example.com/group/project/issues/3'
      })?.id
    ).toBe('repo-1::/tmp/wt-clean')
  })

  it('ignores archived or removing workspaces, isolates distinct hosts/projects, and ranks host matches first', () => {
    const archived = makeWorktree({
      id: 'repo-1::/tmp/archived',
      isArchived: true,
      linkedGitLabIssue: 4
    })
    const removing = makeWorktree({
      id: 'repo-1::/tmp/removing',
      removing: true,
      removalRecorded: true,
      linkedGitLabIssue: 4
    })
    const differentProject = makeWorktree({
      id: 'repo-1::/tmp/other-proj',
      linkedItems: [
        {
          provider: 'gitlab',
          type: 'issue',
          number: 4,
          url: 'https://gitlab.example.com/other/project/issues/4'
        }
      ]
    })
    const folderWorkspace = makeWorktree({
      id: 'folder:fw-1',
      repoId: 'folder-workspace:pg-1',
      hostId: 'local',
      lastActivityAt: 200,
      linkedItems: [
        {
          provider: 'gitlab',
          type: 'issue',
          number: 4,
          url: 'https://gitlab.example.com/group/project/issues/4'
        }
      ]
    })
    const remoteTwin = makeWorktree({
      id: 'repo-1::/tmp/remote',
      hostId: 'ssh:box',
      lastActivityAt: 900,
      linkedItems: [
        {
          provider: 'gitlab',
          type: 'issue',
          number: 4,
          url: 'https://gitlab.example.com/group/project/-/issues/4'
        }
      ]
    })

    expect(
      findGitLabWorkItemWorkspaceAttachment([archived, removing, differentProject], {
        repoId: 'repo-1',
        type: 'issue',
        number: 4,
        url: 'https://gitlab.example.com/group/project/issues/4'
      })
    ).toBeNull()

    expect(
      findGitLabWorkItemWorkspaceAttachment([folderWorkspace, remoteTwin], {
        repoId: 'repo-1',
        repoHostId: 'local',
        type: 'issue',
        number: 4,
        url: 'https://gitlab.example.com/group/project/issues/4'
      })?.id
    ).toBe('folder:fw-1')
  })
})
