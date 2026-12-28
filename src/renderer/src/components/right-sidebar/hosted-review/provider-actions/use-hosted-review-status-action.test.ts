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
  updateMR: vi.fn(),
  toastError:
    vi.fn<(title: string, opts?: { action?: { label: string; onClick: () => void } }) => void>()
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))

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

import {
  executeHostedReviewStatusAction,
  writeHostedReviewStatus
} from './use-hosted-review-status-action'
import { createHostedReviewWriteLockStore } from './use-hosted-review-write-lock'

const repo: Repo = {
  id: 'repo-1',
  displayName: 'orca',
  path: '/repos/orca',
  badgeColor: '#000',
  addedAt: 0,
  executionHostId: 'runtime:env-9'
}
const prRepo = { host: 'github.com', owner: 'stablyai', repo: 'orca' }
const projectRef = { host: 'gitlab.example.com', path: 'group/orca' }
const glArgs = { repoPath: '/repos/orca', repoId: 'repo-1', iid: 77, projectRef }
const base = { status: 'success', mergeable: 'MERGEABLE' } as const
const ghReview = (state: HostedReviewActionInfo['state']): HostedReviewActionInfo => ({
  ...base,
  provider: 'github',
  number: 123,
  state,
  githubRepository: prRepo
})
const glReview = (state: HostedReviewActionInfo['state']): HostedReviewActionInfo => ({
  ...base,
  provider: 'gitlab',
  number: 77,
  state,
  gitlabProject: projectRef
})
const transitions = [
  ['open', 'draft'],
  ['draft', 'open'],
  ['open', 'closed'],
  ['closed', 'open']
] as const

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
    for (const [state, target] of transitions) {
      await expect(
        writeHostedReviewStatus({ review: ghReview(state), repo, isGitLab: false }, target)
      ).resolves.toEqual({ ok: true })
    }
    expect(mocks.markGitHubHostedReviewDraft).toHaveBeenCalledWith(repo, {
      provider: 'github',
      number: 123,
      prRepo
    })
    expect(mocks.markGitHubHostedReviewReadyForReview).toHaveBeenCalledWith({
      repo,
      prNumber: 123,
      prRepo
    })
    expect(mocks.updateGitHubHostedReviewState).toHaveBeenNthCalledWith(1, {
      repo,
      prNumber: 123,
      prRepo,
      nextState: 'closed'
    })
    expect(mocks.updateGitHubHostedReviewState).toHaveBeenNthCalledWith(2, {
      repo,
      prNumber: 123,
      prRepo,
      nextState: 'open'
    })
  })

  it('refuses GitHub convert-to-draft without an exact repo and forwards errorCode', async () => {
    await expect(
      writeHostedReviewStatus(
        { review: { ...ghReview('open'), githubRepository: undefined }, repo, isGitLab: false },
        'draft'
      )
    ).resolves.toEqual({ ok: false, error: '' })
    expect(mocks.markGitHubHostedReviewDraft).not.toHaveBeenCalled()
    mocks.updateGitHubHostedReviewState.mockResolvedValue({
      ok: false,
      error: 'Denied',
      errorCode: 'github.pullRequestPermissionDenied'
    })
    await expect(
      writeHostedReviewStatus({ review: ghReview('open'), repo, isGitLab: false }, 'closed')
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
    for (const [state, target] of transitions) {
      await expect(
        writeHostedReviewStatus({ review: glReview(state), repo, isGitLab: true }, target)
      ).resolves.toEqual({ ok: true })
    }
    expect(mocks.gitLabApiFor).toHaveBeenCalledWith({
      repoPath: '/repos/orca',
      repoOwnerExecutionHostId: 'runtime:env-9'
    })
    expect(mocks.updateMR).toHaveBeenCalledWith({ ...glArgs, updates: { draft: true } })
    expect(mocks.markGitLabHostedReviewReadyForReview).toHaveBeenCalledWith({
      repo,
      mrNumber: 77,
      projectRef
    })
    expect(mocks.closeMR).toHaveBeenCalledWith(glArgs)
    expect(mocks.reopenMR).toHaveBeenCalledWith(glArgs)
  })
})

describe('executeHostedReviewStatusAction retry and read recovery', () => {
  const key = 'host::wt::github::123'
  const toastRetry = (i: number) =>
    mocks.toastError.mock.calls[i]?.[1]?.action?.onClick ?? (() => {})
  const makeRunner = (
    overrides: Partial<Parameters<typeof executeHostedReviewStatusAction>[0]>
  ) => {
    const store = createHostedReviewWriteLockStore()
    const lock = { take: () => store.take(key), release: () => void store.release(key) }
    const run = (): ReturnType<typeof executeHostedReviewStatusAction> =>
      executeHostedReviewStatusAction({
        target: 'closed',
        blocked: false,
        lock,
        isSameReview: () => true,
        stillAllowed: () => true,
        retryAction: () => void run(),
        write: async () => ({ ok: true as const }),
        refresh: async () => true,
        setPending: () => {},
        setActionError: () => {},
        reviewLabel: 'pull request',
        hostName: 'GitHub',
        ...overrides
      })
    return { store, run }
  }

  it('offers write Retry only after recovery read and lock release, and rechecks eligibility', async () => {
    let releaseRead!: (ok: boolean) => void
    const write = vi
      .fn<() => Promise<{ ok: true } | { ok: false; error: string }>>()
      .mockResolvedValueOnce({ ok: false, error: 'ETIMEDOUT' })
      .mockResolvedValueOnce({ ok: true })
    const refresh = vi
      .fn<() => Promise<boolean>>()
      .mockImplementationOnce(() => new Promise<boolean>((r) => (releaseRead = r)))
      .mockResolvedValue(true)
    let sameReview = true
    let allowed = true
    const { store, run } = makeRunner({
      isSameReview: () => sameReview,
      stillAllowed: () => allowed,
      write,
      refresh
    })
    const first = run()
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    expect([store.isHeld(key), mocks.toastError.mock.calls.length]).toEqual([true, 0])
    releaseRead(true)
    await expect(first).resolves.toBe('write-failed')
    expect(store.isHeld(key)).toBe(false)
    allowed = false
    toastRetry(0)()
    allowed = true
    sameReview = false
    toastRetry(0)()
    expect(write).toHaveBeenCalledTimes(1)
    sameReview = true
    toastRetry(0)()
    await vi.waitFor(() => expect([write.mock.calls.length, store.isHeld(key)]).toEqual([2, false]))
  })

  it('reports repeated false or rejected read-only Retry failures without replaying the write', async () => {
    const write = vi.fn(async () => ({ ok: true as const }))
    const refresh = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('offline'))
    const { store, run } = makeRunner({ write, refresh })
    await expect(run()).resolves.toBe('read-failed')
    expect(store.isHeld(key)).toBe(false)
    toastRetry(0)()
    await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(2))
    toastRetry(1)()
    await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(3))
    expect([store.isHeld(key), write.mock.calls.length, refresh.mock.calls.length]).toEqual([
      false,
      1,
      3
    ])
  })
})
