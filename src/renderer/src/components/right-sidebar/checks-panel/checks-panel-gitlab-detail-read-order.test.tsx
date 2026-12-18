// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { wslDistroStoppedMessage } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import {
  App,
  clickRefresh,
  commentBodies,
  entryRead,
  fail,
  jobNames,
  render,
  settle,
  setUpReadOrderFixture,
  tearDownReadOrderFixture,
  tick,
  view
} from './checks-panel-gitlab-detail-read.test-fixture'
import {
  calls,
  details,
  fetchHostedReviewForBranch,
  routeA,
  routeB,
  transportArgs,
  type TransportCall
} from './checks-panel-gitlab-detail-read-data.test-fixture'

// The transport boundary: every GitLab detail read in the panel goes through this one call.
vi.mock('./review-data/gitlab-review-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchGitLabMRDetailsForChecks: vi.fn()
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

beforeEach(setUpReadOrderFixture)
afterEach(tearDownReadOrderFixture)

describe('timer read against a real Refresh on the same review', () => {
  it('keeps the newer Refresh result when the older timer read settles last', async () => {
    await render(<App route={routeA} />)
    await tick()
    expect(calls).toHaveLength(1)
    const { done: refresh } = await clickRefresh()
    expect(calls).toHaveLength(2)
    expect(fetchHostedReviewForBranch).toHaveBeenCalledTimes(1)
    await settle(calls[1], details('refresh'))
    await refresh
    await settle(calls[0], details('timer'))
    expect(jobNames()).toEqual(['job refresh'])
    expect(commentBodies()).toEqual(['comment refresh'])
    expect(view.pipeline?.name).toContain(`#${'refresh'.length}`)
    expect(view.refs.gitLabProjectRefRef.current).toEqual({
      host: 'gitlab.example',
      path: 'group/refresh'
    })
    expect(view.checksLoading).toBe(false)
    expect(view.commentsLoading).toBe(false)
    expect(calls.map((call) => call.args)).toEqual([transportArgs(7), transportArgs(7)])
  })

  it('lets neither the older read paint nor clear loading while the newer one is pending', async () => {
    await render(<App route={routeA} />)
    await tick()
    const { done: refresh } = await clickRefresh()
    await settle(calls[0], details('timer'))
    expect(view.checks).toBeNull()
    expect(view.checksLoading).toBe(true)
    expect(view.commentsLoading).toBe(true)
    await settle(calls[1], details('refresh'))
    await refresh
    expect(jobNames()).toEqual(['job refresh'])
    expect(view.checksLoading).toBe(false)
    expect(view.commentsLoading).toBe(false)
    expect(calls).toHaveLength(2)
  })

  it('holds publication and loading while a newer read never settles', async () => {
    await render(<App route={routeA} />)
    await tick()
    await clickRefresh()
    await settle(calls[0], details('timer'))
    await act(async () => vi.advanceTimersByTimeAsync(5_000))
    expect(view.checks).toBeNull()
    expect(view.checksLoading).toBe(true)
    expect(calls).toHaveLength(2)
  })
})

describe('accepted outcome matrix', () => {
  // Seed an accepted read, then hold an older entry read (A1) behind a newer Refresh (A2).
  async function seededOverlap(): Promise<{ older: TransportCall; newer: TransportCall }> {
    await render(<App route={routeA} />)
    await tick()
    await settle(calls[0], details('seed'))
    expect(view.refs.pollIntervalRef.current).toBe(60_000)
    await entryRead()
    await clickRefresh()
    expect(calls).toHaveLength(3)
    return { older: calls[1], newer: calls[2] }
  }

  it('drops a stale null after a newer success', async () => {
    const { older, newer } = await seededOverlap()
    await settle(newer, details('new'))
    const interval = view.refs.pollIntervalRef.current
    await settle(older, null)
    expect(jobNames()).toEqual(['job new'])
    expect(view.checksError).toBeNull()
    expect(view.commentsError).toBeNull()
    expect(view.refs.pollIntervalRef.current).toBe(interval)
  })

  it('drops a stale rejection after a newer success without logging it', async () => {
    const { older, newer } = await seededOverlap()
    await settle(newer, details('new'))
    await fail(older, new Error('old failure'))
    expect(jobNames()).toEqual(['job new'])
    expect(view.checksError).toBeNull()
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('applies a newest null as the failure, retaining rows and project, and ignores an older success', async () => {
    const { older, newer } = await seededOverlap()
    await settle(newer, null)
    expect(jobNames()).toEqual(['job seed'])
    expect(view.checksError).toContain('GitLab MR details are unavailable')
    expect(view.commentsError).toContain('GitLab MR details are unavailable')
    expect(view.refs.gitLabProjectRefRef.current?.path).toBe('group/seed')
    expect(view.refs.pollIntervalRef.current).toBe(120_000)
    await settle(older, details('old'))
    expect(jobNames()).toEqual(['job seed'])
    expect(commentBodies()).toEqual(['comment seed'])
    expect(view.checksError).toContain('GitLab MR details are unavailable')
    expect(view.refs.pollIntervalRef.current).toBe(120_000)
    expect(view.checksLoading).toBe(false)
  })

  it('applies a newest WSL refusal quietly and once, and ignores an older success', async () => {
    const { older, newer } = await seededOverlap()
    await fail(newer, new Error(wslDistroStoppedMessage('Ubuntu')))
    expect(console.warn).not.toHaveBeenCalled()
    expect(view.checksError).toContain("WSL distro 'Ubuntu' is not running")
    expect(view.refs.pollIntervalRef.current).toBe(120_000)
    await settle(older, details('old'))
    expect(jobNames()).toEqual(['job seed'])
    expect(view.checksError).toContain("WSL distro 'Ubuntu' is not running")
    expect(view.refs.pollIntervalRef.current).toBe(120_000)
  })

  it('logs a newest ordinary rejection once', async () => {
    const { older, newer } = await seededOverlap()
    await fail(newer, new Error('provider down'))
    await fail(older, new Error('older provider down'))
    expect(console.warn).toHaveBeenCalledTimes(1)
    expect(view.checksError).toContain('provider down')
    expect(view.checksError).not.toContain('older')
  })

  it('keeps a newest genuine empty success over an older nonempty one', async () => {
    const { older, newer } = await seededOverlap()
    await settle(newer, details('empty', { empty: true }))
    await settle(older, details('old'))
    expect(view.checks).toEqual([])
    expect(view.pipeline).toBeNull()
    expect(view.comments).toEqual([])
    expect(view.checksError).toBeNull()
    expect(view.commentsError).toBeNull()
  })

  it('lets a newest read whose caller declined still clear its own loading', async () => {
    await render(<App route={routeA} />)
    await tick()
    await settle(calls[0], details('seed'))
    await entryRead()
    let current = true
    await clickRefresh(() => current)
    current = false
    await settle(calls[2], details('declined'))
    expect(jobNames()).toEqual(['job seed'])
    expect(view.checksLoading).toBe(false)
    expect(view.commentsLoading).toBe(false)
    await settle(calls[1], details('old'))
    expect(jobNames()).toEqual(['job seed'])
    expect(view.checksLoading).toBe(false)
  })
})

describe('push-target-only transitions', () => {
  it('keeps a pending timer read, its loading, backoff and signature', async () => {
    await render(<App route={routeA} />)
    await tick()
    view.refs.pollIntervalRef.current = 240_000
    view.refs.prevChecksRef.current = 'seeded-signature'
    await render(
      <App route={{ ...routeA, pushTarget: { remoteName: 'origin', branchName: 'feature-a' } }} />
    )
    await tick()
    expect(view.checksLoading).toBe(true)
    expect(view.commentsLoading).toBe(true)
    expect(view.refs.pollIntervalRef.current).toBe(240_000)
    expect(view.refs.prevChecksRef.current).toBe('seeded-signature')
    expect(calls).toHaveLength(1)
    await settle(calls[0], details('timer'))
    expect(jobNames()).toEqual(['job timer'])
    expect(view.checksLoading).toBe(false)
    expect(calls).toHaveLength(1)
  })

  it('declines a Refresh that lost its caller guard but still clears its own loading', async () => {
    await render(<App route={routeA} />)
    await tick()
    await settle(calls[0], details('seed'))
    const { done: refresh } = await clickRefresh()
    await render(
      <App route={{ ...routeA, pushTarget: { remoteName: 'origin', branchName: 'feature-a' } }} />
    )
    expect(view.checksLoading).toBe(true)
    await settle(calls[1], details('refresh'))
    await refresh
    expect(jobNames()).toEqual(['job seed'])
    expect(view.checksLoading).toBe(false)
    expect(view.commentsLoading).toBe(false)
    expect(calls).toHaveLength(2)
  })

  it('resets on a push target that moves with the owner, and fences the old read', async () => {
    await render(<App route={routeA} />)
    await tick()
    view.refs.pollIntervalRef.current = 240_000
    await render(
      <App route={{ ...routeB, pushTarget: { remoteName: 'origin', branchName: 'feature-b' } }} />
    )
    expect(view.checksLoading).toBe(false)
    expect(view.commentsLoading).toBe(false)
    expect(view.refs.pollIntervalRef.current).not.toBe(240_000)
    await settle(calls[0], details('old'))
    expect(view.checks).toBeNull()
    expect(view.comments).toBeUndefined()
    expect(view.refs.gitLabProjectRefRef.current).toBeNull()
    expect(calls).toHaveLength(1)
  })
})
