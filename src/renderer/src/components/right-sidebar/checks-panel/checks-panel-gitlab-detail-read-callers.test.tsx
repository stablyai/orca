// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, StrictMode } from 'react'
import type { HostedReviewInfo } from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  App,
  clickRefresh,
  commentBodies,
  jobNames,
  render,
  settle,
  setUpReadOrderFixture,
  tearDownReadOrderFixture,
  tick,
  view
} from './checks-panel-gitlab-detail-read.test-fixture'
import {
  callers,
  fetchPRComments,
  fetchPRForBranch,
  gitHubCommentCalls,
  gitHubLookup
} from './checks-panel-gitlab-detail-read-callers.test-fixture'
import {
  calls,
  details,
  fetchHostedReviewForBranch,
  fetchPRChecks,
  flushMicrotasks,
  gitHubCalls,
  gitHubPR,
  gitLabReview,
  publish,
  publishGitHubPR,
  routeA,
  routeB,
  transportArgs,
  writes,
  type Route
} from './checks-panel-gitlab-detail-read-data.test-fixture'

// The transport boundary: every GitLab detail read in the panel goes through this one call.
vi.mock('./review-data/gitlab-review-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchGitLabMRDetailsForChecks: vi.fn()
}))
// The title write itself; the read after it is the panel's own.
vi.mock('@/runtime/repository-gitlab/gitlab-owner-api', () => ({
  gitLabApiFor: () => ({ updateMR: async () => ({ ok: true }) })
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

beforeEach(setUpReadOrderFixture)
afterEach(tearDownReadOrderFixture)

const pushTo = (route: Route, branchName = route.branch): Route => ({
  ...route,
  pushTarget: { remoteName: 'origin', branchName }
})
function ownerKeyFields(): unknown[] {
  const parsed: unknown = JSON.parse(view.readOwner.key ?? '[]')
  return Array.isArray(parsed) ? parsed : []
}
/** The owner key's selected review: null before any review is selected. */
const selectedReview = (): unknown => ownerKeyFields().at(-1)
const hostedReviewCacheKeyOfOwner = (): unknown => ownerKeyFields()[11]

function seedBackoff(): void {
  view.refs.pollIntervalRef.current = 240_000
  view.refs.prevChecksRef.current = 'seeded-signature'
}

async function start<T>(caller: () => Promise<T>): Promise<{ done: Promise<T> }> {
  const started: { done?: Promise<T> } = {}
  await act(async () => {
    started.done = caller()
    await flushMicrotasks()
  })
  const { done } = started
  if (!done) {
    throw new Error('the caller did not start')
  }
  return { done }
}

describe('push-target-only edits that must reset', () => {
  it.each([
    ['suppressed', { suppressedGitHubPR: 42 }, 42],
    ['linked', { linkedPR: 43 }, 43]
  ])(
    'resets a GitHub Refresh for a %s PR (no review selected), then settles it cleanly',
    async (_kind, link, refreshedNumber) => {
      const routeG: Route = { worktreeId: 'wt-g', branch: 'gh-branch', ...link }
      publishGitHubPR(routeG, 42)
      await render(<App route={routeG} />)
      await tick()
      expect(selectedReview()).toBeNull()
      // The existing timer still reads the cached PR's checks; let it settle first.
      expect(fetchPRChecks).toHaveBeenCalledTimes(1)
      await act(async () => {
        gitHubCalls[0].resolve([])
        await flushMicrotasks()
      })
      expect(view.checksLoading).toBe(false)
      seedBackoff()
      gitHubLookup.pr = gitHubPR(refreshedNumber)
      const { done } = await start(() => callers.handleRefresh())
      expect(fetchPRForBranch).toHaveBeenCalledTimes(1)
      expect(fetchPRChecks).toHaveBeenCalledTimes(2)
      expect(fetchPRComments).toHaveBeenCalledTimes(1)
      expect(view.checksLoading).toBe(true)
      expect(view.commentsLoading).toBe(true)
      await render(<App route={pushTo(routeG)} />)
      expect(view.checksLoading).toBe(false)
      expect(view.commentsLoading).toBe(false)
      expect(view.refs.pollIntervalRef.current).toBe(30_000)
      expect(view.refs.prevChecksRef.current).toBe('')
      const written = writes.length
      await act(async () => {
        gitHubCalls[1].resolve([])
        gitHubCommentCalls[0].resolve([])
        await flushMicrotasks()
      })
      await act(async () => done)
      // The superseded click neither paints nor touches loading or backoff.
      expect(writes.slice(written)).toEqual([])
      expect(view.checksLoading).toBe(false)
      expect(view.commentsLoading).toBe(false)
      expect(view.refs.pollIntervalRef.current).toBe(30_000)
      expect(calls).toHaveLength(0)
    }
  )

  it.each([
    ['a pre-selection create read', 'wt-c'],
    ['a selected review timer read', 'wt-a']
  ])('resets %s when the owner changes in the same commit', async (_kind, worktreeId) => {
    const route: Route = worktreeId === 'wt-a' ? routeA : { worktreeId, branch: 'created' }
    await render(<App route={route} />)
    await tick()
    if (worktreeId === 'wt-c') {
      await act(async () => {
        void view.fetchGitLabDetails({ mrNumberOverride: 9, commitAsCurrent: true })
      })
    }
    expect(calls).toHaveLength(1)
    expect(view.checksLoading).toBe(true)
    seedBackoff()
    const owner = view.readOwner
    const epoch = owner.epoch
    // Same push-target-only panel context change, but the worktree copy's owning host moves too.
    await render(<App route={{ ...pushTo(route), copyHostId: 'ssh:conn-b' }} />)
    expect(owner.epoch).toBe(epoch + 1)
    expect(owner.pending).toBeNull()
    expect(view.checksLoading).toBe(false)
    expect(view.commentsLoading).toBe(false)
    expect(view.refs.pollIntervalRef.current).toBe(30_000)
    expect(view.refs.prevChecksRef.current).toBe('')
    await settle(calls[0], details('old'))
    expect(view.checks).toBeNull()
    expect(view.comments).toBeUndefined()
    expect(view.refs.gitLabProjectRefRef.current).toBeNull()
  })
})

describe('push-target-only edits that keep a GitLab read', () => {
  it('keeps a genuine same-owner pre-selection read with its loading, backoff and signature', async () => {
    const created: Route = { worktreeId: 'wt-c', branch: 'created' }
    await render(<App route={created} />)
    seedBackoff()
    await act(async () => {
      void view.fetchGitLabDetails({ mrNumberOverride: 9, commitAsCurrent: true })
    })
    const pending = view.readOwner.pending
    expect(pending).not.toBeNull()
    await render(<App route={pushTo(created)} />)
    expect(selectedReview()).toBeNull()
    expect(view.readOwner.pending).toBe(pending)
    expect(view.checksLoading).toBe(true)
    expect(view.commentsLoading).toBe(true)
    expect(view.refs.pollIntervalRef.current).toBe(240_000)
    expect(view.refs.prevChecksRef.current).toBe('seeded-signature')
    await settle(calls[0], details('create'))
    expect(view.checksLoading).toBe(false)
    expect(view.commentsLoading).toBe(false)
    expect(calls).toHaveLength(1)
  })
})

describe('destinations sharing the review cache key', () => {
  it.each<[string, Route]>([
    ['another worktree on the same branch', { ...routeA, worktreeId: 'wt-a2' }],
    ['the same worktree on another owning host', { ...routeA, copyHostId: 'ssh:conn-b' }]
  ])('fences the old read for %s', async (_kind, destination) => {
    await render(<App route={routeA} />)
    await tick()
    const cacheKey = hostedReviewCacheKeyOfOwner()
    const epoch = view.readOwner.epoch
    await render(<App route={destination} />)
    await tick()
    expect(hostedReviewCacheKeyOfOwner()).toBe(cacheKey)
    expect(view.readOwner.epoch).toBe(epoch + 1)
    expect(view.checksLoading).toBe(false)
    await settle(calls[0], details('old'))
    expect(view.checks).toBeNull()
    expect(view.comments).toBeUndefined()
    expect(view.refs.gitLabProjectRefRef.current).toBeNull()
    // The existing timer's identity is unchanged, so it adds no read now; its next poll reads.
    expect(calls).toHaveLength(1)
    await act(async () => vi.advanceTimersByTimeAsync(120_000))
    expect(calls.map((call) => call.args.iid)).toEqual([7, 7])
    await settle(calls[1], details('destination'))
    expect(jobNames()).toEqual(['job destination'])
    expect(view.checksLoading).toBe(false)
  })
})

describe('ordering across owners and lifetimes', () => {
  it('keeps the A2 result when it settles before B1 and A1 (B eligible)', async () => {
    publish(routeB, gitLabReview(8, 'sha-b'))
    await render(<App route={routeA} />)
    await tick()
    await render(<App route={routeB} />)
    await tick()
    await render(<App route={routeA} />)
    await tick()
    expect(calls.map((call) => call.args.iid)).toEqual([7, 8, 7])
    await settle(calls[2], details('a2'))
    expect(jobNames()).toEqual(['job a2'])
    expect(view.checksLoading).toBe(false)
    await settle(calls[1], details('b1', { headSha: 'sha-b' }))
    await settle(calls[0], details('a1'))
    expect(jobNames()).toEqual(['job a2'])
    expect(commentBodies()).toEqual(['comment a2'])
    expect(view.refs.gitLabProjectRefRef.current?.path).toBe('group/a2')
    expect(view.checksLoading).toBe(false)
  })

  it('orders a read admitted before the Strict Mode replay against a newer Refresh', async () => {
    await render(
      <StrictMode>
        <App route={routeA} />
      </StrictMode>
    )
    await tick()
    const owner = view.readOwner
    // The replay resumed the epoch the first setup opened; the read from before it is still latest.
    expect(owner.epoch).toBe(1)
    expect(calls).toHaveLength(1)
    const first = owner.latest
    expect(owner.pending).toBe(first)
    const { done: refresh } = await clickRefresh()
    expect(owner.latest).toBe((first ?? 0) + 1)
    await settle(calls[0], details('pre-replay'))
    expect(view.checks).toBeNull()
    expect(view.checksLoading).toBe(true)
    await settle(calls[1], details('refresh'))
    await refresh
    expect(jobNames()).toEqual(['job refresh'])
    expect(view.checksLoading).toBe(false)
  })
})

describe('admission against the committed owner', () => {
  it('sends a read routed from the replaced model but lets it claim nothing', async () => {
    publish(routeB, gitLabReview(8, 'sha-b'))
    await render(<App route={routeA} />)
    await tick()
    let probe: { keyKept: boolean; sequenceKept: boolean; pendingKept: boolean } | null = null
    // A committing caller that runs after B commits but before the panel's model ref catches up.
    const onCommit = (read: typeof view.fetchGitLabDetails): void => {
      if (probe) {
        return
      }
      const owner = view.readOwner
      const key = view.refs.asyncResultKeyRef.current
      const { sequence, pending } = owner
      void read({ mrNumberOverride: 7, headShaOverride: 'sha-a', commitAsCurrent: true })
      probe = {
        keyKept: view.refs.asyncResultKeyRef.current === key,
        sequenceKept: owner.sequence === sequence,
        pendingKept: owner.pending === pending
      }
    }
    await render(<App route={routeB} onCommit={onCommit} />)
    await tick()
    expect(probe).toEqual({ keyKept: true, sequenceKept: true, pendingKept: true })
    // Still sent as before; only B's own timer read is admitted.
    expect(calls.map((call) => call.args.iid)).toEqual([7, 7, 8])
    expect(view.checksLoading).toBe(true)
    await settle(calls[1], details('routed-from-a'))
    await settle(calls[0], details('a1'))
    expect(view.checks).toBeNull()
    expect(view.checksLoading).toBe(true)
    await settle(calls[2], details('b', { headSha: 'sha-b' }))
    expect(jobNames()).toEqual(['job b'])
    expect(view.checksLoading).toBe(false)
  })
})

describe('post-write callers', () => {
  it.each(['newer first', 'older first'])(
    'keeps a title save read over the older timer read (%s)',
    async (order) => {
      await render(<App route={routeA} titleDraft="Renamed" />)
      await tick()
      const { done } = await start(() => callers.handleSaveTitle())
      expect(fetchHostedReviewForBranch).toHaveBeenCalledTimes(1)
      expect(calls.map((call) => call.args)).toEqual([transportArgs(7), transportArgs(7)])
      if (order === 'older first') {
        await settle(calls[0], details('timer'))
        expect(view.checks).toBeNull()
        expect(view.checksLoading).toBe(true)
      }
      await settle(calls[1], details('saved'))
      await act(async () => done)
      await settle(calls[0], details('timer'))
      expect(jobNames()).toEqual(['job saved'])
      expect(view.checksLoading).toBe(false)
      expect(view.commentsLoading).toBe(false)
    }
  )

  it('fences a header mutation read once the panel moves to another review', async () => {
    publish(routeB, gitLabReview(8, 'sha-b'))
    await render(<App route={routeA} />)
    await tick()
    await settle(calls[0], details('seed'))
    const { done } = await start(() => callers.refreshHostedReviewAfterMutation())
    expect(calls).toHaveLength(2)
    expect(view.checksLoading).toBe(true)
    await render(<App route={routeB} />)
    await tick()
    expect(calls.map((call) => call.args.iid)).toEqual([7, 7, 8])
    await settle(calls[1], details('mutation'))
    await act(async () => done)
    expect(view.checks).toBeNull()
    expect(view.checksLoading).toBe(true)
    await settle(calls[2], details('b', { headSha: 'sha-b' }))
    expect(jobNames()).toEqual(['job b'])
  })

  it('sends no read for a header mutation whose card lookup returns after the panel moved', async () => {
    await render(<App route={routeA} />)
    await tick()
    let answer: (review: HostedReviewInfo | null) => void = () => {}
    fetchHostedReviewForBranch.mockImplementationOnce(
      () => new Promise<HostedReviewInfo | null>((resolve) => (answer = resolve))
    )
    const { done } = await start(() => callers.refreshHostedReviewAfterMutation())
    await render(<App route={pushTo(routeA, 'elsewhere')} />)
    await act(async () => {
      answer(gitLabReview(7, 'sha-a'))
      await done
    })
    expect(calls).toHaveLength(1)
  })

  it('fences a bulk-acknowledgement follow-up read across an owner change', async () => {
    publish(routeB, gitLabReview(8, 'sha-b'))
    await render(<App route={routeA} />)
    await tick()
    await settle(calls[0], details('seed'))
    // The bulk acknowledgement's exact follow-up call.
    await act(async () => {
      void view.fetchGitLabDetails({ commitAsCurrent: true })
    })
    await render(<App route={routeB} />)
    await tick()
    const selectedKey = view.refs.asyncResultKeyRef.current
    await settle(calls[1], details('ack'))
    expect(view.refs.asyncResultKeyRef.current).toBe(selectedKey)
    expect(view.checks).toBeNull()
    expect(view.checksLoading).toBe(true)
    await settle(calls[2], details('b', { headSha: 'sha-b' }))
    expect(jobNames()).toEqual(['job b'])
    expect(view.checksLoading).toBe(false)
  })
})
