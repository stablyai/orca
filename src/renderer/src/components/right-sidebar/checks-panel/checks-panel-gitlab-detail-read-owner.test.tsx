// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, StrictMode } from 'react'
import {
  App,
  clickRefresh,
  jobNames,
  render,
  renderDiscarded,
  settle,
  setUpReadOrderFixture,
  tearDownReadOrderFixture,
  tick,
  unmountPanel,
  view
} from './checks-panel-gitlab-detail-read.test-fixture'
import {
  calls,
  details,
  fetchPRChecks,
  gitHubCalls,
  gitLabReview,
  publish,
  publishGitHubPR,
  routeA,
  routeB,
  transportArgs,
  writes,
  flushMicrotasks,
  repoA,
  type Route,
  type TestRepo
} from './checks-panel-gitlab-detail-read-data.test-fixture'

// The transport boundary: every GitLab detail read in the panel goes through this one call.
vi.mock('./review-data/gitlab-review-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchGitLabMRDetailsForChecks: vi.fn()
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

beforeEach(setUpReadOrderFixture)
afterEach(tearDownReadOrderFixture)

describe('A -> B -> A with an obsolete A1', () => {
  async function returnToAWithA1Held(): Promise<void> {
    await render(<App route={routeA} />)
    await tick()
    await render(<App route={routeB} />)
    await tick()
    await render(<App route={routeA} />)
    await tick()
    // The timer's existing in-flight suppression still holds the return; no read is added.
    expect(calls).toHaveLength(1)
    expect(view.checksLoading).toBe(false)
  }

  it('fences A1 on owner retirement alone (B ineligible, no A2 admitted first)', async () => {
    await returnToAWithA1Held()
    await settle(calls[0], details('a1'))
    expect(view.checks).toBeNull()
    expect(view.comments).toBeUndefined()
    expect(view.refs.gitLabProjectRefRef.current).toBeNull()
    // A1's settlement lets the existing timer take its own next read, which A1 never painted over.
    expect(calls.map((call) => call.args)).toEqual([
      transportArgs(7),
      transportArgs(7, repoA, true)
    ])
    expect(view.checksLoading).toBe(true)
    await settle(calls[1], details('timer'))
    expect(jobNames()).toEqual(['job timer'])
    expect(view.checksLoading).toBe(false)
  })

  it('keeps a Refresh-admitted A2 over a later-settling A1 (B ineligible)', async () => {
    await returnToAWithA1Held()
    const { done: refresh } = await clickRefresh()
    expect(calls.map((call) => call.args)).toEqual([transportArgs(7), transportArgs(7)])
    await settle(calls[1], details('a2'))
    await refresh
    expect(jobNames()).toEqual(['job a2'])
    await settle(calls[0], details('a1'))
    expect(jobNames()).toEqual(['job a2'])
    expect(view.refs.gitLabProjectRefRef.current?.path).toBe('group/a2')
  })

  it('keeps A1 unpainted and off A2 loading when A1 settles first (B ineligible)', async () => {
    await returnToAWithA1Held()
    const { done: refresh } = await clickRefresh()
    await settle(calls[0], details('a1'))
    expect(view.checks).toBeNull()
    expect(view.checksLoading).toBe(true)
    // The timer's own next read is now the latest admission, so it, not A2, publishes.
    expect(calls.map((call) => call.args)).toEqual([
      transportArgs(7),
      transportArgs(7),
      transportArgs(7, repoA, true)
    ])
    await settle(calls[1], details('a2'))
    await refresh
    expect(view.checks).toBeNull()
    expect(view.checksLoading).toBe(true)
    await settle(calls[2], details('a3'))
    expect(jobNames()).toEqual(['job a3'])
    expect(view.checksLoading).toBe(false)
  })

  it('keeps a timer-admitted A2 after a B timer claimed the slot (B eligible)', async () => {
    publish(routeB, gitLabReview(8, 'sha-b'))
    await render(<App route={routeA} />)
    await tick()
    await render(<App route={routeB} />)
    await tick()
    expect(calls.map((call) => call.args.iid)).toEqual([7, 8])
    await render(<App route={routeA} />)
    await tick()
    expect(calls.map((call) => call.args)).toEqual([
      transportArgs(7),
      transportArgs(8),
      transportArgs(7)
    ])
    expect(view.checksLoading).toBe(true)
    await settle(calls[0], details('a1'))
    await settle(calls[1], details('b1', { headSha: 'sha-b' }))
    expect(view.checks).toBeNull()
    expect(view.checksLoading).toBe(true)
    await settle(calls[2], details('a2'))
    expect(jobNames()).toEqual(['job a2'])
    expect(view.checksLoading).toBe(false)
  })
})

describe('provider and host isolation while the destination is loading', () => {
  it('keeps a GitHub destination loading and unpainted when the old GitLab read settles', async () => {
    const routeG: Route = { worktreeId: 'wt-g', branch: 'gh-branch' }
    publishGitHubPR(routeG, 21)
    await render(<App route={routeA} />)
    await tick()
    await render(<App route={routeG} />)
    await tick()
    expect(fetchPRChecks).toHaveBeenCalledTimes(1)
    expect(view.checksLoading).toBe(true)
    // GitHub comments have their own reader; the GitLab read's comment loading was retired.
    expect(view.commentsLoading).toBe(false)
    await settle(calls[0], details('gitlab'))
    expect(view.checks).toBeNull()
    expect(view.comments).toBeUndefined()
    expect(view.checksLoading).toBe(true)
    expect(view.refs.gitLabProjectRefRef.current).toBeNull()
    await act(async () => {
      gitHubCalls[0].resolve([])
      await flushMicrotasks()
    })
    expect(view.checks).toEqual([])
    expect(view.checksLoading).toBe(false)
    expect(calls).toHaveLength(1)
  })

  it('keeps a host twin destination loading and unpainted when the old read settles', async () => {
    const twinRepo: TestRepo = { ...repoA, connectionId: 'conn-b' }
    const twin: Route = { ...routeA, repo: twinRepo }
    publish(twin, gitLabReview(7, 'sha-a'))
    await render(<App route={routeA} />)
    await tick()
    await render(<App route={twin} />)
    await tick()
    expect(calls.map((call) => call.args)).toEqual([transportArgs(7), transportArgs(7, twinRepo)])
    expect(view.checksLoading).toBe(true)
    await settle(calls[0], details('local'))
    expect(view.checks).toBeNull()
    expect(view.checksLoading).toBe(true)
    expect(view.commentsLoading).toBe(true)
    await settle(calls[1], details('twin'))
    expect(jobNames()).toEqual(['job twin'])
    expect(view.refs.gitLabProjectRefRef.current?.path).toBe('group/twin')
  })
})

describe('post-write and override callers', () => {
  it('keeps a same-owner committing override over an older timer read', async () => {
    await render(<App route={routeA} />)
    await tick()
    // Bulk acknowledgement's follow-up read.
    await act(async () => {
      void view.fetchGitLabDetails({ commitAsCurrent: true })
    })
    expect(calls.map((call) => call.args)).toEqual([transportArgs(7), transportArgs(7)])
    await settle(calls[1], details('ack'))
    await settle(calls[0], details('timer'))
    expect(jobNames()).toEqual(['job ack'])
  })

  it('refuses a predecessor create read once its successor owner commits', async () => {
    const created: Route = { worktreeId: 'wt-c', branch: 'created' }
    await render(<App route={created} />)
    await tick()
    expect(calls).toHaveLength(0)
    // The create flow's read for the MR it just opened, before the card is published.
    await act(async () => {
      void view.fetchGitLabDetails({
        mrNumberOverride: 9,
        headShaOverride: 'sha-9',
        commitAsCurrent: true
      })
    })
    expect(view.checksLoading).toBe(true)
    await act(async () => publish(created, gitLabReview(9, 'sha-9')))
    await tick()
    expect(calls.map((call) => call.args.iid)).toEqual([9, 9])
    await settle(calls[0], details('predecessor', { headSha: 'sha-9' }))
    expect(view.checks).toBeNull()
    expect(view.checksLoading).toBe(true)
    await settle(calls[1], details('successor', { headSha: 'sha-9' }))
    expect(jobNames()).toEqual(['job successor'])
    expect(view.checksLoading).toBe(false)
  })

  it('publishes a create read admitted after its successor committed', async () => {
    const created: Route = { worktreeId: 'wt-c', branch: 'created' }
    await render(<App route={created} />)
    await act(async () => publish(created, gitLabReview(9, 'sha-9')))
    await tick()
    await act(async () => {
      void view.fetchGitLabDetails({
        mrNumberOverride: 9,
        headShaOverride: 'sha-9',
        commitAsCurrent: true
      })
    })
    expect(calls).toHaveLength(2)
    await settle(calls[1], details('create', { headSha: 'sha-9' }))
    await settle(calls[0], details('timer', { headSha: 'sha-9' }))
    expect(jobNames()).toEqual(['job create'])
  })

  it('keeps a pending pre-selection create read through a push-target-only change', async () => {
    const created: Route = { worktreeId: 'wt-c', branch: 'created' }
    await render(<App route={created} />)
    await act(async () => {
      void view.fetchGitLabDetails({ mrNumberOverride: 9, commitAsCurrent: true })
    })
    await render(
      <App route={{ ...created, pushTarget: { remoteName: 'origin', branchName: 'created' } }} />
    )
    expect(view.checksLoading).toBe(true)
    expect(view.commentsLoading).toBe(true)
    await settle(calls[0], details('create'))
    // The selected-request guard declines it; it still retires its own loading.
    expect(view.checks).toBeNull()
    expect(view.checksLoading).toBe(false)
    expect(view.commentsLoading).toBe(false)
    expect(calls).toHaveLength(1)
  })
})

describe('render and mount lifetimes', () => {
  it('lets a Strict Mode replay keep the current read and fence it on owner change', async () => {
    await render(
      <StrictMode>
        <App route={routeA} />
      </StrictMode>
    )
    await tick()
    expect(calls).toHaveLength(1)
    await settle(calls[0], details('strict'))
    expect(jobNames()).toEqual(['job strict'])
    expect(view.checksLoading).toBe(false)
    const { done: refresh } = await clickRefresh()
    await render(
      <StrictMode>
        <App route={routeB} />
      </StrictMode>
    )
    await settle(calls[1], details('late'))
    await refresh
    expect(view.checks).toBeNull()
    expect(view.checksLoading).toBe(false)
  })

  it('keeps the epoch through a discarded render', async () => {
    await render(<App route={routeA} />)
    await tick()
    const owner = view.readOwner
    const epoch = owner.epoch
    await renderDiscarded(routeB)
    expect(owner.epoch).toBe(epoch)
    expect(owner.live).toBe(true)
    const written = writes.length
    await settle(calls[0], details('a1'))
    // The composer's render-time selected-request key is a baseline caller guard the discarded
    // render already moved, so A1 publishes nothing; it still retires its own loading. (The
    // suspended transition holds the panel's next commit, so read the writes, not the view.)
    expect(writes.slice(written)).toEqual(['checksLoading:false', 'commentsLoading:false'])
    expect(owner.pending).toBeNull()
    expect(calls).toHaveLength(1)
  })

  it('writes nothing after unmount, and a remount reads afresh', async () => {
    await render(<App route={routeA} />)
    await tick()
    const owner = view.readOwner
    unmountPanel()
    expect(owner.live).toBe(false)
    const written = writes.length
    await settle(calls[0], details('disposed'))
    expect(writes).toHaveLength(written)
    await render(<App route={routeA} />)
    await tick()
    expect(calls).toHaveLength(2)
    await settle(calls[1], details('remount'))
    expect(jobNames()).toEqual(['job remount'])
  })
})
