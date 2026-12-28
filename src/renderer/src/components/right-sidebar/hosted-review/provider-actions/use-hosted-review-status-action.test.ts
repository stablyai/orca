import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { HostedReviewActionInfo } from './use-hosted-review-actions'

const mocks = vi.hoisted(() => ({
  markGitHubHostedReviewDraft: vi.fn(),
  markGitHubHostedReviewReadyForReview: vi.fn(),
  updateGitHubHostedReviewState: vi.fn(),
  markGitLabHostedReviewReadyForReview: vi.fn(),
  gitLabApiFor: vi.fn(),
  closeMR: vi.fn(),
  reopenMR: vi.fn(),
  updateMR: vi.fn()
}))

vi.mock('@/runtime/source-control/reviews/hosted-review-properties-client', () => ({
  markGitHubHostedReviewDraft: mocks.markGitHubHostedReviewDraft
}))

vi.mock('./hosted-review-github-actions', () => ({
  markGitHubHostedReviewReadyForReview: mocks.markGitHubHostedReviewReadyForReview,
  updateGitHubHostedReviewState: mocks.updateGitHubHostedReviewState
}))

vi.mock('./hosted-review-gitlab-actions', () => ({
  markGitLabHostedReviewReadyForReview: mocks.markGitLabHostedReviewReadyForReview
}))

vi.mock('@/runtime/repository-gitlab/gitlab-owner-api', () => ({
  gitLabApiFor: mocks.gitLabApiFor
}))

import { writeHostedReviewStatus } from './use-hosted-review-status-action'

const repo: Repo = {
  id: 'repo-1',
  displayName: 'orca',
  path: '/repos/orca',
  badgeColor: '#000000',
  addedAt: 0,
  executionHostId: 'runtime:env-9'
}

function githubReview(state: HostedReviewActionInfo['state']): HostedReviewActionInfo {
  return {
    provider: 'github',
    number: 123,
    state,
    status: 'success',
    mergeable: 'MERGEABLE',
    githubRepository: { host: 'github.com', owner: 'stablyai', repo: 'orca' }
  }
}

function gitlabReview(state: HostedReviewActionInfo['state']): HostedReviewActionInfo {
  return {
    provider: 'gitlab',
    number: 77,
    state,
    status: 'success',
    mergeable: 'MERGEABLE',
    gitlabProject: { host: 'gitlab.example.com', path: 'group/orca' }
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.gitLabApiFor.mockReturnValue({
    closeMR: mocks.closeMR,
    reopenMR: mocks.reopenMR,
    updateMR: mocks.updateMR
  })
})

describe('writeHostedReviewStatus', () => {
  it('routes GitHub convert-to-draft, ready, close, and reopen with exact repo targeting', async () => {
    mocks.markGitHubHostedReviewDraft.mockResolvedValue({ ok: true })
    mocks.markGitHubHostedReviewReadyForReview.mockResolvedValue({ ok: true })
    mocks.updateGitHubHostedReviewState.mockResolvedValue({ ok: true })

    await expect(
      writeHostedReviewStatus({ review: githubReview('open'), repo, isGitLab: false }, 'draft')
    ).resolves.toEqual({ ok: true })
    expect(mocks.markGitHubHostedReviewDraft).toHaveBeenCalledWith(repo, {
      provider: 'github',
      number: 123,
      prRepo: { host: 'github.com', owner: 'stablyai', repo: 'orca' }
    })

    await expect(
      writeHostedReviewStatus({ review: githubReview('draft'), repo, isGitLab: false }, 'open')
    ).resolves.toEqual({ ok: true })
    expect(mocks.markGitHubHostedReviewReadyForReview).toHaveBeenCalledWith({
      repo,
      prNumber: 123,
      prRepo: { host: 'github.com', owner: 'stablyai', repo: 'orca' }
    })

    await expect(
      writeHostedReviewStatus({ review: githubReview('open'), repo, isGitLab: false }, 'closed')
    ).resolves.toEqual({ ok: true })
    expect(mocks.updateGitHubHostedReviewState).toHaveBeenCalledWith({
      repo,
      prNumber: 123,
      prRepo: { host: 'github.com', owner: 'stablyai', repo: 'orca' },
      nextState: 'closed'
    })

    await expect(
      writeHostedReviewStatus({ review: githubReview('closed'), repo, isGitLab: false }, 'open')
    ).resolves.toEqual({ ok: true })
    expect(mocks.updateGitHubHostedReviewState).toHaveBeenCalledWith({
      repo,
      prNumber: 123,
      prRepo: { host: 'github.com', owner: 'stablyai', repo: 'orca' },
      nextState: 'open'
    })
  })

  it('refuses GitHub convert-to-draft cleanly without an exact repository and forwards errorCode', async () => {
    const noRepoReview = { ...githubReview('open'), githubRepository: undefined }
    await expect(
      writeHostedReviewStatus({ review: noRepoReview, repo, isGitLab: false }, 'draft')
    ).resolves.toEqual({ ok: false, error: '' })
    expect(mocks.markGitHubHostedReviewDraft).not.toHaveBeenCalled()

    mocks.updateGitHubHostedReviewState.mockResolvedValue({
      ok: false,
      error: 'Denied',
      errorCode: 'github.pullRequestPermissionDenied'
    })
    await expect(
      writeHostedReviewStatus({ review: githubReview('open'), repo, isGitLab: false }, 'closed')
    ).resolves.toEqual({
      ok: false,
      error: "You don't have permission to edit this pull request. Check your GitHub token scopes.",
      errorCode: 'github.pullRequestPermissionDenied'
    })
  })

  it('routes GitLab draft, ready, close, and reopen through the repo execution host', async () => {
    mocks.updateMR.mockResolvedValue({ ok: true })
    mocks.markGitLabHostedReviewReadyForReview.mockResolvedValue({ ok: true })
    mocks.closeMR.mockResolvedValue({ ok: true })
    mocks.reopenMR.mockResolvedValue({ ok: true })

    await expect(
      writeHostedReviewStatus({ review: gitlabReview('open'), repo, isGitLab: true }, 'draft')
    ).resolves.toEqual({ ok: true })
    expect(mocks.gitLabApiFor).toHaveBeenCalledWith({
      repoPath: '/repos/orca',
      repoOwnerExecutionHostId: 'runtime:env-9'
    })
    expect(mocks.updateMR).toHaveBeenCalledWith({
      repoPath: '/repos/orca',
      repoId: 'repo-1',
      iid: 77,
      projectRef: { host: 'gitlab.example.com', path: 'group/orca' },
      updates: { draft: true }
    })

    await expect(
      writeHostedReviewStatus({ review: gitlabReview('draft'), repo, isGitLab: true }, 'open')
    ).resolves.toEqual({ ok: true })
    expect(mocks.markGitLabHostedReviewReadyForReview).toHaveBeenCalledWith({
      repo,
      mrNumber: 77,
      projectRef: { host: 'gitlab.example.com', path: 'group/orca' }
    })

    await expect(
      writeHostedReviewStatus({ review: gitlabReview('open'), repo, isGitLab: true }, 'closed')
    ).resolves.toEqual({ ok: true })
    expect(mocks.closeMR).toHaveBeenCalledWith({
      repoPath: '/repos/orca',
      repoId: 'repo-1',
      iid: 77,
      projectRef: { host: 'gitlab.example.com', path: 'group/orca' }
    })

    await expect(
      writeHostedReviewStatus({ review: gitlabReview('closed'), repo, isGitLab: true }, 'open')
    ).resolves.toEqual({ ok: true })
    expect(mocks.reopenMR).toHaveBeenCalledWith({
      repoPath: '/repos/orca',
      repoId: 'repo-1',
      iid: 77,
      projectRef: { host: 'gitlab.example.com', path: 'group/orca' }
    })
  })
})
