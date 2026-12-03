// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitLabWorkItem, GitLabWorkItemDetails } from '../../../../shared/gitlab/gitlab-types'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import type { Worktree } from '../../../../shared/worktree/types'
import { useAppStore } from '@/store/index'
import GitLabItemDialog from './GitLabItemDialog'

const api = vi.hoisted(() => ({
  workItemDetails: vi.fn(),
  mergeMR: vi.fn(),
  closeMR: vi.fn(),
  updateMR: vi.fn(),
  updateMRReviewers: vi.fn(),
  listLabels: vi.fn()
}))
vi.mock('@/runtime/repository-gitlab/gitlab-owner-api', () => ({ gitLabApiFor: () => api }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

function mr(number: number, state: GitLabWorkItem['state'] = 'opened'): GitLabWorkItem {
  return {
    id: `gitlab-mr-${number}`,
    type: 'mr',
    number,
    title: `MR ${number}`,
    state,
    url: `https://gitlab.example.test/g/p/-/merge_requests/${number}`,
    labels: [],
    updatedAt: '2026-11-01',
    author: null,
    repoId: 'repo-1'
  }
}
function detailsFor(item: GitLabWorkItem, reviewer: string): GitLabWorkItemDetails {
  return {
    item,
    body: '',
    comments: [],
    reviewers: [{ id: 1, username: reviewer, name: reviewer, avatarUrl: '' }]
  }
}

afterEach(() => {
  cleanup()
  useAppStore.setState({ worktreesByRepo: {}, folderWorkspaces: [] })
  vi.clearAllMocks()
})

describe('GitLabItemDialog reconciliation', () => {
  it('drops the previous source details when only the task source changes', async () => {
    const source: TaskSourceContext = {
      kind: 'task-source',
      provider: 'gitlab',
      projectId: 'p',
      hostId: 'runtime:server',
      repoId: 'a'
    }
    api.workItemDetails.mockResolvedValueOnce(detailsFor(mr(7, 'merged'), 'alice'))
    const view = render(
      <GitLabItemDialog
        item={mr(7)}
        repoPath="/repo"
        repoId="repo-1"
        sourceContext={source}
        onClose={vi.fn()}
      />
    )
    await waitFor(() => expect(screen.getByText('alice')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull()

    // Same item id, IID, repo, path and execution host; only the routed source repo differs.
    api.workItemDetails.mockReturnValueOnce(new Promise(() => {}))
    view.rerender(
      <GitLabItemDialog
        item={mr(7)}
        repoPath="/repo"
        repoId="repo-1"
        sourceContext={{ ...source, repoId: 'b' }}
        onClose={vi.fn()}
      />
    )

    expect(screen.queryByText('alice')).toBeNull()
    expect(screen.getByRole('button', { name: 'Merge' })).toBeTruthy()
  })

  it('shows the attached workspace and opens it instead of creating a new workspace', () => {
    const attachedWorktree: Worktree = {
      id: 'repo-1::/tmp/fix-mr-7',
      repoId: 'repo-1',
      displayName: 'fix/mr-7',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      linkedGitLabMR: 7,
      linkedGitLabIssue: null,
      linkedItems: [
        {
          provider: 'gitlab',
          type: 'mr',
          number: 7,
          url: 'https://gitlab.example.test/g/p/merge_requests/7'
        }
      ],
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 100,
      path: '/tmp/fix-mr-7',
      head: 'abc',
      branch: 'fix/mr-7',
      isBare: false,
      isMainWorktree: false
    }
    useAppStore.setState({ worktreesByRepo: { 'repo-1': [attachedWorktree] } })
    api.workItemDetails.mockReturnValueOnce(new Promise(() => {}))
    const onOpenWorkspace = vi.fn()
    const onCreateWorkspace = vi.fn()

    render(
      <GitLabItemDialog
        item={mr(7)}
        repoPath="/repo"
        repoId="repo-1"
        onOpenWorkspace={onOpenWorkspace}
        onCreateWorkspace={onCreateWorkspace}
        onClose={vi.fn()}
      />
    )

    expect(screen.getByText('fix/mr-7')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open workspace' }))
    expect(onOpenWorkspace).toHaveBeenCalledTimes(1)
    expect(onCreateWorkspace).not.toHaveBeenCalled()
  })
})
