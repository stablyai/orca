import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import type { HostedReviewActionState } from './use-hosted-review-action-state'

const mocks = vi.hoisted(() => ({
  draft: vi.fn(),
  ready: vi.fn(),
  state: vi.fn(),
  merge: vi.fn(),
  autoMerge: vi.fn(),
  glReady: vi.fn(),
  glApi: vi.fn(),
  closeMR: vi.fn(),
  reopenMR: vi.fn(),
  updateMR: vi.fn(),
  toastError:
    vi.fn<(title: string, opts?: { action?: { label: string; onClick: () => void } }) => void>()
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/runtime/source-control/reviews/hosted-review-properties-client', () => ({
  markGitHubHostedReviewDraft: mocks.draft
}))
vi.mock('./hosted-review-github-actions', () => ({
  markGitHubHostedReviewReadyForReview: mocks.ready,
  updateGitHubHostedReviewState: mocks.state,
  mergeGitHubHostedReview: mocks.merge,
  setGitHubHostedReviewAutoMerge: mocks.autoMerge
}))
vi.mock(import('./hosted-review-gitlab-actions'), async (importOriginal) => ({
  ...(await importOriginal()),
  markGitLabHostedReviewReadyForReview: mocks.glReady
}))
vi.mock('@/runtime/repository-gitlab/gitlab-owner-api', () => ({ gitLabApiFor: mocks.glApi }))

import {
  executeHostedReviewStatusAction,
  writeHostedReviewStatus
} from './use-hosted-review-status-action'
import { useHostedReviewActions, type HostedReviewActionInfo } from './use-hosted-review-actions'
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
const glSelector = {
  repoPath: '/repos/orca',
  repoId: 'repo-1',
  repoOwnerExecutionHostId: 'runtime:env-9'
}
const glArgs = { ...glSelector, iid: 77, projectRef }
const base = { status: 'success', mergeable: 'MERGEABLE' } as const
const ok = { ok: true } as const
const reviewOf = (
  provider: 'github' | 'gitlab',
  state: HostedReviewActionInfo['state']
): HostedReviewActionInfo =>
  provider === 'github'
    ? { ...base, provider, number: 123, state, githubRepository: prRepo }
    : { ...base, provider, number: 77, state, gitlabProject: projectRef }
const transitions = [
  ['open', 'draft'],
  ['draft', 'open'],
  ['open', 'closed'],
  ['closed', 'open']
] as const

beforeEach(() => {
  vi.clearAllMocks()
  for (const fn of [
    mocks.draft,
    mocks.ready,
    mocks.state,
    mocks.glReady,
    mocks.closeMR,
    mocks.reopenMR,
    mocks.updateMR
  ]) {
    fn.mockResolvedValue(ok)
  }
  mocks.glApi.mockReturnValue({
    closeMR: mocks.closeMR,
    reopenMR: mocks.reopenMR,
    updateMR: mocks.updateMR
  })
})

describe('writeHostedReviewStatus', () => {
  const runWrite = (
    provider: 'github' | 'gitlab',
    state: HostedReviewActionInfo['state'],
    target: (typeof transitions)[number][1],
    extra?: Partial<HostedReviewActionInfo>
  ) =>
    writeHostedReviewStatus(
      { review: { ...reviewOf(provider, state), ...extra }, repo, isGitLab: provider === 'gitlab' },
      target
    )

  it('routes GitHub convert-to-draft, ready, close, and reopen with exact repo targeting', async () => {
    for (const [state, target] of transitions) {
      await expect(runWrite('github', state, target)).resolves.toEqual(ok)
    }
    const ghTarget = { repo, prNumber: 123, prRepo }
    expect(mocks.draft).toHaveBeenCalledWith(repo, { provider: 'github', number: 123, prRepo })
    expect(mocks.ready).toHaveBeenCalledWith(ghTarget)
    expect(mocks.state.mock.calls).toEqual([
      [{ ...ghTarget, nextState: 'closed' }],
      [{ ...ghTarget, nextState: 'open' }]
    ])
  })

  it('refuses GitHub convert-to-draft without an exact repo and forwards errorCode', async () => {
    await expect(
      runWrite('github', 'open', 'draft', { githubRepository: undefined })
    ).resolves.toEqual({ ok: false, error: '' })
    expect(mocks.draft).not.toHaveBeenCalled()
    mocks.state.mockResolvedValue({
      ok: false,
      error: 'Denied',
      errorCode: 'github.pullRequestPermissionDenied'
    })
    await expect(runWrite('github', 'open', 'closed')).resolves.toEqual({
      ok: false,
      error: "You don't have permission to edit this pull request. Check your GitHub token scopes.",
      errorCode: 'github.pullRequestPermissionDenied'
    })
  })

  it('routes GitLab draft, ready, close, and reopen through the repo execution host', async () => {
    for (const [state, target] of transitions) {
      await expect(runWrite('gitlab', state, target)).resolves.toEqual(ok)
    }
    expect(mocks.glApi).toHaveBeenCalledWith(glSelector)
    expect(mocks.updateMR).toHaveBeenCalledWith({ ...glArgs, updates: { draft: true } })
    expect(mocks.glReady).toHaveBeenCalledWith({ repo, mrNumber: 77, projectRef })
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
        write: async () => ok,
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
      .mockResolvedValueOnce(ok)
    const refresh = vi
      .fn<() => Promise<boolean>>()
      .mockImplementationOnce(() => new Promise<boolean>((r) => (releaseRead = r)))
      .mockResolvedValue(true)
    let [sameReview, allowed] = [true, true]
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
    const write = vi.fn(async () => ok)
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

describe('merge busy state', () => {
  const start = (action: 'handleMerge' | 'handleAutoMerge') => {
    const store = createHostedReviewWriteLockStore()
    const seen: { merging: boolean; error: string | null; held: () => boolean } = {
      merging: false,
      error: null,
      held: () => store.isHeld('key')
    }
    const actionState: HostedReviewActionState = {
      reviewActionKey: 'key',
      merging: false,
      setMerging: (next) => void (seen.merging = next),
      readying: false,
      setReadying: () => {},
      stateUpdating: null,
      setStateUpdating: () => {},
      statusPending: null,
      setStatusPending: () => {},
      actionError: null,
      setActionError: (next) => void (seen.error = next),
      writeLock: {
        writing: false,
        isHeld: seen.held,
        take: () => store.take('key'),
        release: () => void store.release('key')
      }
    }
    let finishRead!: () => void
    const refresh = vi.fn(() => new Promise<void>((resolve) => (finishRead = resolve)))
    let actions!: ReturnType<typeof useHostedReviewActions>
    const Probe = () => {
      actions = useHostedReviewActions({
        review: reviewOf('github', 'open'),
        repo,
        isGitLab: false,
        shortLabel: 'PR',
        reviewLabel: 'pull request',
        defaultMergeMethod: 'squash',
        autoMergeAction: { kind: 'enable', label: 'Enable auto-merge', tooltip: '' },
        actionState,
        onRefreshReview: refresh
      })
      return null
    }
    renderToStaticMarkup(
      React.createElement(
        ConfirmationDialogContext.Provider,
        { value: async () => true },
        React.createElement(Probe)
      )
    )
    return { seen, refresh, done: actions[action](), finishRead: () => finishRead() }
  }

  it.each([
    ['handleMerge', mocks.merge],
    ['handleAutoMerge', mocks.autoMerge]
  ] as const)(
    '%s stays merging through the follow-up read, but not after a failure',
    async (action, write) => {
      write.mockResolvedValueOnce(ok)
      const success = start(action)
      await vi.waitFor(() => expect(success.refresh).toHaveBeenCalledTimes(1))
      expect(success.seen).toMatchObject({ merging: true, error: null })
      success.finishRead()
      await success.done
      expect([success.seen.merging, success.seen.held()]).toEqual([false, false])

      write.mockResolvedValueOnce({ ok: false, error: 'Merge refused' })
      const failure = start(action)
      await vi.waitFor(() => expect(failure.refresh).toHaveBeenCalledTimes(1))
      expect(failure.seen).toMatchObject({ merging: false, error: 'Merge refused' })
      expect(failure.seen.held()).toBe(true)
      failure.finishRead()
      await failure.done
      expect(failure.seen.held()).toBe(false)
    }
  )
})
