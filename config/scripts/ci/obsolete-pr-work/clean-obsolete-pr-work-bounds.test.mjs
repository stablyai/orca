// Regression tests for the C1 review findings: sweep progress, decision-time freshness, attempt caps,
// malformed concurrency groups and owner:branch mapping of fork and closed-PR runs.
import { describe, expect, it } from 'vitest'
import { rotateWindow } from '../../../../.github/scripts/clean-obsolete-pr-work.mjs'
import {
  OLD_SHA,
  SAME_REPO,
  cache,
  closedPr,
  fakeGithub,
  openPr,
  prRun,
  repoRef,
  sweep
} from './obsolete-pr-work-fakes.mjs'

describe('CI-C1-01: bounded sweeps make progress on closed-PR caches', () => {
  // Open PRs 1..openCount sort ahead of the closed ones, which starved them under a fixed order.
  function crowdedWorld(openCount, closedNumbers) {
    const prs = {}
    const caches = []
    for (let n = 1; n <= openCount; n += 1) {
      prs[n] = openPr(n)
      caches.push(cache(n, `refs/pull/${n}/merge`))
    }
    for (const n of closedNumbers) {
      prs[n] = closedPr(n)
      caches.push(cache(n, `refs/pull/${n}/merge`), cache(n + 10_000, `refs/pull/${n}/merge`))
    }
    return { prs, caches }
  }
  const limits = { maxPrLookups: 5, maxHeadResolves: 1, maxRunCancellations: 1, maxOpenPrPages: 1 }
  const closedLeft = (world) =>
    world.caches.filter((entry) => world.prs[entry.id % 10_000]?.state === 'closed')

  async function sweepUntilDrained(world, maxSweeps, failures) {
    for (let slot = 0; slot < maxSweeps; slot += 1) {
      const fake = fakeGithub({ ...world, failures })
      const { summary } = await sweep(fake, { limits, now: slot * 3_600_000 })
      expect(summary.lookups).toBeLessThanOrEqual(limits.maxPrLookups)
      if (closedLeft(world).length === 0) {
        return slot + 1
      }
    }
    return Infinity
  }

  it('drains closed caches first when the open-PR hint is complete', async () => {
    const world = crowdedWorld(12, [13, 14, 15, 16])
    expect(await sweepUntilDrained(world, 2)).toBe(2)
    expect(world.caches.map((entry) => entry.id).toSorted((a, b) => a - b)).toEqual(
      Array.from({ length: 12 }, (_, i) => i + 1)
    )
  })

  it('still drains every closed cache by rotation when the hint is unavailable', async () => {
    const world = crowdedWorld(12, [13, 14, 15, 16])
    const failures = { 'pulls.list': () => 500 }
    // 16 candidates, a window of 3: one pass of ceil(16 / 3) = 6 chunks, and one more after deletions
    // shift chunk boundaries, bound the drain at 12 sweeps.
    expect(await sweepUntilDrained(world, 12, failures)).toBeLessThanOrEqual(12)
    expect(world.caches).toHaveLength(12)
  })

  it('still drains every closed cache when the hint is truncated', async () => {
    // 150 open PRs, one 100-PR hint page: PRs 1..50 look unopened, so 54 candidates share a window of 3,
    // and two passes of ceil(54 / 3) = 18 chunks bound the drain.
    const world = crowdedWorld(150, [151, 152, 153, 154])
    expect(await sweepUntilDrained(world, 36)).toBeLessThanOrEqual(36)
    expect(world.caches).toHaveLength(150)
  })

  it('rotates by whole windows so consecutive slots cover the list', () => {
    const list = [1, 2, 3, 4, 5, 6, 7]
    const seen = new Set()
    for (let slot = 0; slot < 3; slot += 1) {
      rotateWindow(list, 3, slot)
        .slice(0, 3)
        .forEach((n) => seen.add(n))
    }
    expect([...seen].toSorted()).toEqual(list)
  })
})

describe('CI-C1-02: decision-time freshness before each cancellation', () => {
  it('skips the cancellation when the PR is reopened mid-batch', async () => {
    const fake = fakeGithub({
      prs: { 7: [closedPr(7), openPr(7, { sha: OLD_SHA })] },
      caches: [cache(1, 'refs/pull/7/merge')],
      runs: [prRun(100, 7)]
    })
    const { summary } = await sweep(fake)
    expect(summary.deleted).toEqual([1])
    expect(fake.named('cancelWorkflowRun')).toEqual([])
  })

  it('skips the cancellation when the head moves onto the run mid-batch', async () => {
    const MID_SHA = 'c'.repeat(40)
    const fake = fakeGithub({
      prs: { 7: [openPr(7), openPr(7), openPr(7, { sha: MID_SHA })] },
      runs: [prRun(100, 7), prRun(101, 7, { head_sha: MID_SHA })]
    })
    const { summary } = await sweep(fake)
    expect(summary.cancelled).toEqual([100])
    expect(fake.named('pulls.get')).toHaveLength(3)
  })
})

describe('CI-C1-03: attempted calls count against caps', () => {
  // One cache on each of three closed PRs, so the per-PR stop after a failure does not mask the cap.
  const closedCaches = () => ({
    prs: { 1: closedPr(1), 2: closedPr(2), 3: closedPr(3) },
    caches: [1, 2, 3].map((n) => cache(n, `refs/pull/${n}/merge`))
  })
  const limits = { maxCacheDeletions: 2, maxRunCancellations: 1 }

  it.each([500, 404])('a %i delete still uses up the deletion cap', async (status) => {
    const fake = fakeGithub({
      ...closedCaches(),
      failures: { deleteActionsCacheById: () => status }
    })
    const { summary } = await sweep(fake, { limits })
    expect(fake.named('deleteActionsCacheById')).toHaveLength(2)
    expect(summary).toMatchObject({ deleted: [], deleteAttempts: 2, deferred: 1 })
  })

  // Runs of two PRs, so the per-PR stop after a failed cancel does not mask the cap.
  it.each([409, 500])('a %i cancel still uses up the cancellation cap', async (status) => {
    const fake = fakeGithub({
      prs: { 7: openPr(7), 8: openPr(8) },
      runs: [prRun(100, 7), prRun(101, 8, { status: 'queued' })],
      failures: { cancelWorkflowRun: () => status }
    })
    const { summary } = await sweep(fake, { limits })
    expect(fake.named('cancelWorkflowRun')).toHaveLength(1)
    expect(summary).toMatchObject({ cancelled: [], cancelAttempts: 1, deferred: 1 })
  })

  it('counts failed lookups against the lookup cap', async () => {
    const fake = fakeGithub({
      prs: {},
      caches: [1, 2, 3].map((n) => cache(n, `refs/pull/${n}/merge`))
    })
    const { summary } = await sweep(fake, {
      limits: { maxPrLookups: 2, maxHeadResolves: 0, maxRunCancellations: 0 }
    })
    expect(fake.named('pulls.get')).toHaveLength(2)
    expect(summary.lookups).toBe(2)
  })
})

describe('CI-C1-04: malformed concurrency-group responses', () => {
  const malformed = [
    null,
    'text',
    { group_name: 'pr-checks-7' },
    { group_name: 'pr-checks-7', group_members: 'x' },
    { group_name: 'pr-checks-other', group_members: [] },
    { group_name: 'pr-checks-7', group_members: [null] },
    { group_name: 'pr-checks-7', group_members: [{ run_id: '100' }] },
    { group_name: 'pr-checks-7', group_members: [{ run_id: 100 }, { run_id: -1 }] }
  ]

  it.each(malformed.map((body) => [JSON.stringify(body), body]))(
    'surfaces %s and cancels nothing from it',
    async (_label, body) => {
      const fake = fakeGithub({
        prs: { 7: closedPr(7) },
        rawGroups: { 'pr-checks-7': body },
        runs: [prRun(100, 7)]
      })
      const { summary } = await sweep(fake, { prNumber: 7, closed: true })
      expect(summary.errors).toEqual([
        'Malformed concurrency group response for pr-checks-7; skipped'
      ])
      expect(fake.named('getWorkflowRun')).toEqual([])
      expect(fake.named('cancelWorkflowRun')).toEqual([])
    }
  )
})

describe('CI-C1-05: fork and closed-PR runs mapped through owner:branch', () => {
  const FORK = repoRef('fork/r')
  const forkRun = (id, overrides = {}) =>
    prRun(id, 20, { pull_requests: [], head_repository: FORK, head_branch: 'feat', ...overrides })
  const forkPr = (pr) => ({
    ...pr,
    head: { ...pr.head, ref: 'feat', repo: { id: FORK.id, full_name: 'fork/r' } }
  })
  const run = (pr, heads = { 'fork:feat': [pr] }, runs = [forkRun(100)]) =>
    sweep(fakeGithub({ prs: { 20: pr }, heads, runs }))

  it('cancels a superseded run of an open fork PR after a fresh lookup', async () => {
    const pr = forkPr(openPr(20))
    const { summary } = await run(pr)
    expect(summary.cancelled).toEqual([100])
  })

  it('cancels a run of a closed, unmerged fork PR', async () => {
    const { summary } = await run(forkPr(closedPr(20)))
    expect(summary.cancelled).toEqual([100])
  })

  it('keeps a run of a merged fork PR', async () => {
    const { summary } = await run(forkPr(closedPr(20, { merged: true })))
    expect(summary.cancelled).toEqual([])
  })

  it('maps a closed same-repo PR run whose pull_requests is empty', async () => {
    const pr = closedPr(30)
    const runs = [
      prRun(100, 30, {
        pull_requests: [],
        head_repository: { ...SAME_REPO, owner: { login: 'o' } }
      })
    ]
    const fake = fakeGithub({ prs: { 30: pr }, heads: { 'o:branch-30': [pr] }, runs })
    const { summary } = await sweep(fake)
    expect(fake.named('pulls.list')[0].params).toMatchObject({ state: 'all', head: 'o:branch-30' })
    expect(summary.cancelled).toEqual([100])
  })

  it.each([
    ['two PRs from one branch', (pr) => [pr, { ...pr, number: 21 }]],
    ['a PR into another base', (pr) => [{ ...pr, base: { repo: { full_name: 'other/r' } } }]],
    [
      'a PR from another fork',
      (pr) => [{ ...pr, head: { ...pr.head, repo: { full_name: 'x/r' } } }]
    ],
    ['a full page', (pr) => [pr, ...Array.from({ length: 9 }, () => ({ number: 0 }))]],
    ['no PR', () => []]
  ])('skips %s without any PR lookup', async (_label, listed) => {
    const pr = forkPr(openPr(20))
    const fake = fakeGithub({
      prs: { 20: pr },
      heads: { 'fork:feat': listed(pr) },
      runs: [forkRun(100)]
    })
    const { summary } = await sweep(fake)
    expect(fake.named('pulls.list')).toHaveLength(1)
    expect(fake.named('pulls.get')).toEqual([])
    expect(summary.cancelled).toEqual([])
  })

  it('never resolves a run whose fork was deleted', async () => {
    const fake = fakeGithub({ runs: [forkRun(100, { head_repository: null })] })
    await sweep(fake)
    expect(fake.named('pulls.list')).toEqual([])
  })

  it('caps head lookups per sweep and counts them as PR lookups', async () => {
    const runs = [forkRun(100), forkRun(101, { head_branch: 'other' })]
    const fake = fakeGithub({ runs })
    const { summary } = await sweep(fake, { limits: { maxHeadResolves: 1 } })
    expect(fake.named('pulls.list')).toHaveLength(1)
    expect(summary).toMatchObject({ lookups: 1, deferred: 1 })
  })
})
