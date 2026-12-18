// @vitest-environment happy-dom

import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { GitHubListRestoreWrite } from './listing/task-page-github-list-scroll-restore'
import { useTaskPageGitHubDetail } from './use-task-page-github-detail'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function makeRepo(id: string, canonicalKey: string): Repo {
  return {
    id,
    path: `/repos/${id}`,
    displayName: id,
    badgeColor: '#6366f1',
    addedAt: 100,
    gitRemoteIdentity: {
      canonicalKey,
      remoteName: 'origin',
      remoteUrl: `https://${canonicalKey}.git`
    }
  }
}

function makeGitLabWorkItem(repoId: string): GitLabWorkItem {
  return {
    id: `gl-${repoId}-1`,
    type: 'issue',
    number: 1,
    title: 'GitLab Issue 1',
    state: 'opened',
    url: `https://gitlab.com/org/${repoId}/-/issues/1`,
    labels: [],
    updatedAt: '2026-01-01T00:00:00Z',
    author: 'tanuki',
    repoId
  }
}

function createDetailModel(input: {
  repos: Repo[]
  selectedRepos: Repo[]
  primaryRepo: Repo | null
  gitlabDialogItem: GitLabWorkItem | null
}) {
  const githubListScrollRef: React.RefObject<HTMLDivElement | null> = { current: null }
  const githubListScrollTopRef: React.RefObject<number> = { current: 0 }
  const pendingGithubScrollRestoreRef: React.RefObject<number | null> = { current: null }
  const githubListRestoreWriteRef: React.RefObject<GitHubListRestoreWrite | null> = {
    current: null
  }
  const currentPageRef: React.RefObject<number> = { current: 0 }
  const taskListPositionRef: React.RefObject<{
    contextKey: string
    page: number
    scrollTop: number
  } | null> = { current: null }

  return {
    pageData: {},
    openTaskPage: vi.fn(),
    repos: input.repos,
    selectedRepos: input.selectedRepos,
    primaryRepo: input.primaryRepo,
    setGithubMode: vi.fn(),
    gitlabDialogItem: input.gitlabDialogItem,
    appliedTaskSearch: '',
    githubPerRepoPageLimit: 30,
    githubResumeContextKey: '',
    pages: [],
    currentPage: 0,
    currentPageRef,
    githubListScrollRef,
    githubListScrollTopRef,
    pendingGithubScrollRestoreRef,
    githubListRestoreWriteRef,
    taskListPositionRef
  }
}

describe('useTaskPageGitHubDetail gitlabDialogRepo', () => {
  it('resolves the GitLab dialog repo from all repos even when excluded from selectedRepos', () => {
    const repoA = makeRepo('repo-a', 'gitlab.com/org/repo-a')
    const repoB = makeRepo('repo-b', 'gitlab.com/org/repo-b')
    const model = createDetailModel({
      repos: [repoA, repoB],
      selectedRepos: [repoA],
      primaryRepo: repoA,
      gitlabDialogItem: makeGitLabWorkItem('repo-b')
    })

    const { result } = renderHook(() => useTaskPageGitHubDetail(model))

    expect(result.current.gitlabDialogRepo).toBe(repoB)
  })

  it('returns null instead of falling back to an unrelated primaryRepo when the item repo is absent', () => {
    const repoA = makeRepo('repo-a', 'gitlab.com/org/repo-a')
    const model = createDetailModel({
      repos: [repoA],
      selectedRepos: [repoA],
      primaryRepo: repoA,
      gitlabDialogItem: makeGitLabWorkItem('repo-missing')
    })

    const { result } = renderHook(() => useTaskPageGitHubDetail(model))

    expect(result.current.gitlabDialogRepo).toBeNull()
  })
})
