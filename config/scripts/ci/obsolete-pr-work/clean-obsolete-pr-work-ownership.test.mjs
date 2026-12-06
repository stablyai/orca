// Regression tests for the C2 review findings: run ownership and PR lifetime, per-group workflow
// binding, fair windows across priority groups, failing-PR isolation and truncated run listings.
import { describe, expect, it } from 'vitest'
import { runDisposition, splitWindow } from '../../../../.github/scripts/clean-obsolete-pr-work.mjs'
import {
  REPO_ID,
  cache,
  closedPr,
  fakeGithub,
  idOf,
  openPr,
  prRun,
  sweep
} from './obsolete-pr-work-fakes.mjs'

const context = { repoId: REPO_ID, fullName: 'o/r', path: '.github/workflows/pr.yml' }

describe('CI-C1-05: run ownership and PR lifetime', () => {
  it('keeps a run created before the PR opened', () => {
    const pr = openPr(7, { createdAt: '2026-12-05T09:30:00Z' })
    expect(runDisposition(prRun(1, 7), pr, context)).toBeNull()
    expect(runDisposition(prRun(1, 7), openPr(7, { createdAt: 'garbage' }), context)).toBeNull()
    expect(runDisposition(prRun(1, 7), openPr(7), context)).toBe('superseded')
  })

  it('keeps a closed PR run rerun after the close, and cancels one started before it', () => {
    const pr = closedPr(7)
    const rerun = prRun(1, 7, { run_attempt: 2, run_started_at: '2026-12-05T10:30:00Z' })
    expect(runDisposition(rerun, pr, context)).toBeNull()
    expect(runDisposition({ ...rerun, run_started_at: 'garbage' }, pr, context)).toBeNull()
    const started = prRun(1, 7, { run_started_at: '2026-12-05T09:30:00Z' })
    expect(runDisposition(started, pr, context)).toBe('closed')
  })

  it('cancels a superseded open PR run even when it was rerun on the old head', () => {
    const rerun = prRun(1, 7, { run_attempt: 3, run_started_at: '2026-12-05T11:00:00Z' })
    expect(runDisposition(rerun, openPr(7), context)).toBe('superseded')
  })

  it('keeps runs whose repository, base or workflow does not match', () => {
    const pr = openPr(7)
    expect(
      runDisposition(
        prRun(1, 7, { repository: { id: idOf('x/r'), full_name: 'x/r' } }),
        pr,
        context
      )
    ).toBeNull()
    expect(runDisposition(prRun(1, 7, { repository: undefined }), pr, context)).toBeNull()
    expect(runDisposition(prRun(1, 7), openPr(7, { base: 'x/r' }), context)).toBeNull()
    const mobile = { ...context, path: '.github/workflows/mobile.yml' }
    expect(runDisposition(prRun(1, 7), pr, mobile)).toBeNull()
  })

  it('keeps a linked run when a second PR ever used the same owner:branch', async () => {
    const pr = openPr(7)
    const older = { ...closedPr(3, { ref: 'branch-7' }) }
    const fake = fakeGithub({ prs: { 7: pr, 3: older }, runs: [prRun(100, 7)] })
    const { summary } = await sweep(fake)
    expect(fake.named('pulls.list')[0].params).toMatchObject({ state: 'all', head: 'o:branch-7' })
    expect(fake.named('pulls.get')).toEqual([])
    expect(summary.cancelled).toEqual([])
  })

  const ids = (base, head) => ({ base: { repo: { id: base } }, head: { repo: { id: head } } })
  it.each([
    ['another base repo id', ids(idOf('x/r'), REPO_ID)],
    ['another head repo id', ids(REPO_ID, idOf('x/r'))],
    ['no base repo id', ids(undefined, REPO_ID)],
    ['no head repo id', ids(REPO_ID, undefined)],
    ['a different PR than owner:branch', { number: 8, ...ids(REPO_ID, REPO_ID) }]
  ])('keeps a run whose pull_requests link names %s', async (_label, link) => {
    const fake = fakeGithub({
      prs: { 7: openPr(7) },
      runs: [prRun(100, 7, { pull_requests: [{ number: 7, ...link }] })]
    })
    const { summary } = await sweep(fake)
    expect(summary.cancelled).toEqual([])
    expect(fake.named('pulls.get')).toEqual([])
  })

  it('keeps a run whose repository is another repo', async () => {
    const fake = fakeGithub({
      prs: { 7: openPr(7) },
      runs: [prRun(100, 7, { repository: { id: idOf('x/r'), full_name: 'x/r' } })]
    })
    const { summary } = await sweep(fake)
    expect(summary.cancelled).toEqual([])
  })

  it('binds each fast-path concurrency group to its own workflow', async () => {
    const fake = fakeGithub({
      prs: { 7: closedPr(7) },
      groups: { 'pr-checks-7': [{ run_id: 100 }], 'mobile-7': [{ run_id: 101 }] },
      runs: [
        prRun(100, 7, { path: '.github/workflows/mobile.yml' }),
        prRun(101, 7, { path: '.github/workflows/mobile.yml' })
      ]
    })
    const { summary, core } = await sweep(fake, { prNumber: 7, closed: true })
    expect(summary.cancelled).toEqual([101])
    expect(core.lines.info).toContain('Run 100 in pr-checks-7 is not a pr.yml run; skipped')
  })
})

describe('CI-C1-01: fair windows and failing-PR isolation', () => {
  it('gives each non-empty priority group a share, spilling unused slots', () => {
    expect(splitWindow(4, 20, 3, 0)).toEqual([3, 1])
    expect(splitWindow(100, 20, 3, 0)).toEqual([20, 3])
    expect(splitWindow(100, 200, 50, 0)).toEqual([75, 25])
    expect(splitWindow(4, 0, 9, 0)).toEqual([0, 4])
    expect(splitWindow(4, 9, 0, 0)).toEqual([4, 0])
    expect([0, 1].map((slot) => splitWindow(1, 5, 5, slot))).toEqual([
      [1, 0],
      [0, 1]
    ])
  })

  it('cancels open-PR runs while a crowd of closed PRs drains, keeping open caches', async () => {
    const prs = {}
    const caches = []
    const runs = []
    for (let n = 1; n <= 20; n += 1) {
      prs[n] = closedPr(n, { merged: true })
      caches.push(cache(n, `refs/pull/${n}/merge`))
    }
    for (const n of [21, 22, 23]) {
      prs[n] = openPr(n)
      caches.push(cache(n, `refs/pull/${n}/merge`))
      runs.push(prRun(100 + n, n))
    }
    // window = 10 - 3 - 3 = 4: three closed PRs and one open PR per sweep.
    const limits = { maxPrLookups: 10, maxHeadResolves: 3, maxRunCancellations: 3 }
    let cancelledBy = 0
    for (let slot = 0; slot < 14; slot += 1) {
      const fake = fakeGithub({ prs, caches, runs })
      await sweep(fake, { limits, now: slot * 3_600_000 })
      if (slot < 3) {
        cancelledBy = runs.filter((run) => run.status === 'completed').length
      }
    }
    expect(cancelledBy).toBe(3)
    expect(caches.map((entry) => entry.id)).toEqual([21, 22, 23])
  })

  it('stops deleting for a PR after its first failure so other PRs still drain', async () => {
    const caches = [
      ...Array.from({ length: 10 }, (_, i) => cache(i + 1, 'refs/pull/1/merge')),
      ...[2, 3, 4].map((n) => cache(100 + n, `refs/pull/${n}/merge`))
    ]
    const fake = fakeGithub({
      prs: { 1: closedPr(1), 2: closedPr(2), 3: closedPr(3), 4: closedPr(4) },
      caches,
      failures: { deleteActionsCacheById: ({ cache_id }) => (cache_id < 100 ? 500 : 0) }
    })
    const { summary } = await sweep(fake, { limits: { maxCacheDeletions: 4 } })
    expect(summary.deleted).toEqual([102, 103, 104])
    expect(summary.deleteAttempts).toBeLessThanOrEqual(4)
    expect(summary.errors).toEqual(['delete closed PR #1 cache 1 (10 B) failed (500)'])
  })

  it('starts each sweep at a different PR', async () => {
    const world = () => ({
      prs: { 1: closedPr(1), 2: closedPr(2), 3: closedPr(3) },
      caches: [1, 2, 3].map((n) => cache(n, `refs/pull/${n}/merge`))
    })
    const firsts = []
    for (let slot = 0; slot < 3; slot += 1) {
      const fake = fakeGithub(world())
      await sweep(fake, { now: slot * 3_600_000 })
      firsts.push(fake.named('pulls.get')[0].params.pull_number)
    }
    expect(firsts).toEqual([1, 2, 3])
  })
})

describe('CI-C2-01: run listings past the 1,000-result search cap', () => {
  const queued = (count) =>
    Array.from({ length: count }, (_, i) =>
      prRun(i + 1, 1, { status: 'queued', path: '.github/workflows/release-cut.yml' })
    )

  it('warns when a status listing stops at 1,000 of more matching runs', async () => {
    const fake = fakeGithub({ runs: queued(1250) })
    const { summary, core } = await sweep(fake)
    const warning = 'Listing queued runs stopped at 1000 of 1250 matching runs'
    expect(
      fake.named('listWorkflowRunsForRepo').filter((c) => c.params.status === 'queued')
    ).toHaveLength(10)
    expect(summary.warnings).toEqual([warning])
    expect(core.lines.warning).toContain(warning)
    expect(core.lines.info.at(-1)).toContain('1 warning(s)')
  })

  it('stays quiet when the listing is complete', async () => {
    const { summary } = await sweep(fakeGithub({ runs: queued(250) }))
    expect(summary.warnings).toEqual([])
  })
})
