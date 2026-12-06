// Regression tests for the C3 review findings: decoupled rotation stages and per-item rotation inside a
// PR, immutable numeric repository ids on every cancellation path, and closed-PR rerun protection with
// a decision-time getWorkflowRun re-check.
import { describe, expect, it } from 'vitest'
import { main, runDisposition } from '../../../../.github/scripts/clean-obsolete-pr-work.mjs'
import {
  MUTATIONS,
  REPO_ID,
  cache,
  closedPr,
  fakeCore,
  fakeGithub,
  idOf,
  openPr,
  prRun,
  repoRef,
  sweep
} from './obsolete-pr-work-fakes.mjs'

const HOUR = 3_600_000
const context = { repoId: REPO_ID, fullName: 'o/r', path: '.github/workflows/pr.yml' }
const mutations = (fake) => fake.calls.filter((call) => MUTATIONS.has(call.name))

describe('CI-C1-01: rotation stages never move in lockstep', () => {
  it('reaches a run in head chunk 0 whose PR sits in window chunk 1 within H * W sweeps', async () => {
    // Two owner:branch labels, one resolved per sweep (H = 2); four closed PRs, two per window (W = 2).
    const limits = {
      maxPrLookups: 4,
      maxHeadResolves: 1,
      maxRunCancellations: 1,
      maxCacheDeletions: 0
    }
    const visited = new Set()
    const cancelledAt = []
    for (let slot = 0; slot < 4; slot += 1) {
      const prs = Object.fromEntries([1, 2, 3, 4].map((n) => [n, closedPr(n)]))
      const fake = fakeGithub({
        prs,
        caches: [1, 2, 3, 4].map((n) => cache(n, `refs/pull/${n}/merge`)),
        runs: [prRun(100, 3), prRun(200, 99, { head_branch: 'zzz', pull_requests: [] })]
      })
      const { summary } = await sweep(fake, { limits, now: slot * HOUR })
      expect(summary.lookups).toBeLessThanOrEqual(limits.maxPrLookups)
      const head = fake.named('pulls.list').find((call) => call.params.head)?.params.head
      const window = fake.named('pulls.get').map((call) => call.params.pull_number)
      visited.add(`${head} ${Math.min(...window) <= 2 ? 0 : 1}`)
      if (summary.cancelled.includes(100)) {
        cancelledAt.push(slot)
      }
    }
    expect(visited).toEqual(new Set(['o:branch-3 0', 'o:branch-3 1', 'o:zzz 0', 'o:zzz 1']))
    expect(cancelledAt).toEqual([2])
  })

  it('reaches every batch start within each PR-window chunk', async () => {
    // Window 2 over four closed PRs (W = 2) with room for one deletion: PR 1 always fails and leads
    // chunk 0 unless the batch start moves independently of the chunk digit.
    const caches = [1, 2, 3, 4].map((n) => cache(n, `refs/pull/${n}/merge`))
    const prs = Object.fromEntries([1, 2, 3, 4].map((n) => [n, closedPr(n)]))
    const limits = {
      maxPrLookups: 2,
      maxHeadResolves: 0,
      maxRunCancellations: 0,
      maxCacheDeletions: 1
    }
    for (let slot = 0; slot < 4; slot += 1) {
      const failures = { deleteActionsCacheById: ({ cache_id }) => (cache_id === 1 ? 500 : 0) }
      await sweep(fakeGithub({ prs, caches, failures }), { limits, now: slot * HOUR })
    }
    expect(caches.map((entry) => entry.id)).toEqual([1])
  })

  it('drains the other caches of a PR whose first cache always fails to delete', async () => {
    const caches = [1, 2, 3].map((id) => cache(id, 'refs/pull/1/merge'))
    const limits = { maxCacheDeletions: 4 }
    let sweeps = 0
    while (caches.some((entry) => entry.id !== 1) && sweeps < 3) {
      const fake = fakeGithub({
        prs: { 1: closedPr(1) },
        caches,
        failures: { deleteActionsCacheById: ({ cache_id }) => (cache_id === 1 ? 500 : 0) }
      })
      const { summary } = await sweep(fake, { limits, now: sweeps * HOUR })
      const deletes = fake.named('deleteActionsCacheById')
      expect(summary.deleteAttempts).toBeLessThanOrEqual(limits.maxCacheDeletions)
      expect(deletes.filter((call) => call.params.cache_id === 1).length).toBeLessThanOrEqual(1)
      sweeps += 1
    }
    expect(caches.map((entry) => entry.id)).toEqual([1])
    expect(sweeps).toBeLessThanOrEqual(2)
  })

  it.each([1, 2])(
    'cancels the other runs of a PR whose first run always fails to cancel (cap %i)',
    async (cap) => {
      // Queued runs are listed first, so the always-failing run 100 leads the PR's runs.
      const runs = [prRun(100, 1, { status: 'queued' }), prRun(101, 1)]
      let sweeps = 0
      while (runs[1].status !== 'completed' && sweeps < 3) {
        const fake = fakeGithub({
          prs: { 1: openPr(1) },
          runs,
          failures: { cancelWorkflowRun: ({ run_id }) => (run_id === 100 ? 500 : 0) }
        })
        const { summary } = await sweep(fake, {
          limits: { maxRunCancellations: cap },
          now: sweeps * HOUR
        })
        const cancels = fake.named('cancelWorkflowRun')
        expect(summary.cancelAttempts).toBeLessThanOrEqual(cap)
        expect(cancels.filter((call) => call.params.run_id === 100).length).toBeLessThanOrEqual(1)
        sweeps += 1
      }
      expect(runs.map((run) => run.status)).toEqual(['queued', 'completed'])
      expect(sweeps).toBeLessThanOrEqual(2)
    }
  )

  it('stops cancelling for a PR after its first failure so another PR still gets the cap', async () => {
    const fake = fakeGithub({
      prs: { 1: openPr(1), 2: openPr(2) },
      runs: [prRun(100, 1), prRun(101, 1, { status: 'queued' }), prRun(200, 2)],
      failures: { cancelWorkflowRun: ({ run_id }) => (run_id < 200 ? 500 : 0) }
    })
    const { summary } = await sweep(fake, { limits: { maxRunCancellations: 2 } })
    expect(fake.named('cancelWorkflowRun').map((call) => call.params.run_id)).toEqual([101, 200])
    expect(summary.cancelled).toEqual([200])
  })
})

describe('CI-C1-05: immutable numeric repository ids', () => {
  const pr = openPr(7)
  const renamed = (name, id) => ({ id, full_name: name, owner: { login: name.split('/')[0] } })

  it('keeps runs whose names match but whose repository ids do not', () => {
    expect(runDisposition(prRun(1, 7), pr, context)).toBe('superseded')
    for (const repository of [{ id: 7, full_name: 'o/r' }, { full_name: 'o/r' }, { id: '42' }]) {
      expect(runDisposition(prRun(1, 7, { repository }), pr, context)).toBeNull()
    }
    for (const head_repository of [renamed('o/r', 7), renamed('o/r', undefined), null]) {
      expect(runDisposition(prRun(1, 7, { head_repository }), pr, context)).toBeNull()
    }
    for (const repo of [{ id: 7, full_name: 'o/r' }, { full_name: 'o/r' }]) {
      expect(runDisposition(prRun(1, 7), { ...pr, base: { repo } }, context)).toBeNull()
      expect(runDisposition(prRun(1, 7), { ...pr, head: { ...pr.head, repo } }, context)).toBeNull()
    }
    expect(runDisposition(prRun(1, 7), pr, { ...context, repoId: undefined })).toBeNull()
  })

  it('keeps a fork run on the fast path, where the head must be this repository', () => {
    const fork = repoRef('fork/r')
    const forkPr = { ...pr, head: { ...pr.head, repo: { id: fork.id, full_name: 'fork/r' } } }
    const run = prRun(1, 7, { head_repository: fork })
    expect(runDisposition(run, forkPr, context)).toBe('superseded')
    expect(runDisposition(run, forkPr, { ...context, sameRepo: true })).toBeNull()
    expect(runDisposition(prRun(1, 7), pr, { ...context, sameRepo: true })).toBe('superseded')
  })

  it('deletes no cache of a closed PR whose base repository id differs', async () => {
    const other = { ...closedPr(7), base: { repo: { id: 7, full_name: 'o/r' } } }
    const fake = fakeGithub({ prs: { 7: other }, caches: [cache(1, 'refs/pull/7/merge')] })
    const { summary } = await sweep(fake)
    expect(fake.named('deleteActionsCacheById')).toEqual([])
    expect(summary.deleted).toEqual([])
  })

  it('skips a sweep run whose repository id differs, before any lookup', async () => {
    const repository = { id: 7, full_name: 'o/r' }
    const fake = fakeGithub({ prs: { 7: pr }, runs: [prRun(100, 7, { repository })] })
    const { summary } = await sweep(fake)
    expect(fake.named('pulls.list')).toEqual([])
    expect(summary.cancelled).toEqual([])
  })

  it('skips a fast-path run whose repository or head repository id differs', async () => {
    const fake = fakeGithub({
      prs: { 7: closedPr(7) },
      groups: { 'pr-checks-7': [{ run_id: 100 }, { run_id: 101 }, { run_id: 102 }] },
      runs: [
        prRun(100, 7, { repository: { id: 7, full_name: 'o/r' } }),
        prRun(101, 7, { head_repository: renamed('o/r', 7) }),
        prRun(102, 7)
      ]
    })
    const { summary } = await sweep(fake, { prNumber: 7, closed: true })
    expect(summary.cancelled).toEqual([102])
  })

  it('skips a fork run whose fork was recreated under the same name', async () => {
    const fork = repoRef('fork/r')
    const forkPr = { ...openPr(20), head: { ...openPr(20).head, ref: 'feat', repo: { ...fork } } }
    const recreated = renamed('fork/r', fork.id + 500)
    const run = prRun(100, 20, {
      pull_requests: [],
      head_repository: recreated,
      head_branch: 'feat'
    })
    const fake = fakeGithub({ prs: { 20: forkPr }, heads: { 'fork:feat': [forkPr] }, runs: [run] })
    const { summary } = await sweep(fake)
    expect(fake.named('pulls.list')).toHaveLength(1)
    expect(fake.named('pulls.get')).toEqual([])
    expect(summary.cancelled).toEqual([])
  })

  it('skips an owner:branch PR whose base or head repository id differs', async () => {
    for (const listed of [
      { ...pr, base: { repo: { id: 7, full_name: 'o/r' } } },
      { ...pr, head: { ...pr.head, repo: { id: idOf('x/r'), full_name: 'o/r' } } }
    ]) {
      const fake = fakeGithub({
        prs: { 7: pr },
        heads: { 'o:branch-7': [listed] },
        runs: [prRun(100, 7)]
      })
      const { summary } = await sweep(fake)
      expect(fake.named('pulls.get')).toEqual([])
      expect(summary.cancelled).toEqual([])
    }
  })

  describe('main resolves the repository id', () => {
    const start = async (payload, world = {}) => {
      const fake = fakeGithub({
        prs: { 7: closedPr(7) },
        caches: [cache(1, 'refs/pull/7/merge')],
        groups: { 'pr-checks-7': [{ run_id: 100 }] },
        runs: [prRun(100, 7)],
        ...world
      })
      const core = fakeCore()
      const pull_request = { number: 7, merged: false, head: { repo: { full_name: 'o/r' } } }
      const event = { action: 'closed', pull_request, ...payload }
      const ctx = { eventName: 'pull_request', payload: event, repo: { owner: 'o', repo: 'r' } }
      const summary = await main({ github: fake.github, context: ctx, core, env: {} })
      return { fake, core, summary }
    }

    it('uses the payload id without any repos.get', async () => {
      const { fake, summary } = await start({ repository: { id: REPO_ID, full_name: 'o/r' } })
      expect(fake.named('repos.get')).toEqual([])
      expect(summary).toMatchObject({ repoLookups: 0, cancelled: [100], deleted: [1] })
    })

    it.each([
      ['no repository', {}],
      ['another repository', { repository: { id: 7, full_name: 'x/r' } }],
      ['a non-numeric id', { repository: { id: '42', full_name: 'o/r' } }]
    ])('falls back to one repos.get for %s', async (_label, payload) => {
      const { fake, summary } = await start(payload)
      expect(fake.named('repos.get')).toHaveLength(1)
      expect(summary).toMatchObject({ repoLookups: 1, cancelled: [100], deleted: [1] })
    })

    it.each([
      ['no id', { full_name: 'o/r' }],
      ['a string id', { id: '42', full_name: 'o/r' }],
      ['another repository', { id: 7, full_name: 'x/r' }]
    ])('fails closed with zero mutations when repos.get returns %s', async (_label, repository) => {
      const { fake, core, summary } = await start({}, { repository })
      expect(fake.calls.map((call) => call.name)).toEqual(['repos.get'])
      expect(mutations(fake)).toEqual([])
      expect(summary.errors).toEqual([
        'Repository id of o/r could not be verified; nothing was cancelled or deleted'
      ])
      expect(core.lines.setFailed[0]).toContain('could not be verified')
    })

    it.each([404, 500])('fails closed when repos.get answers %i', async (status) => {
      const { fake, summary } = await start({}, { failures: { 'repos.get': () => status } })
      expect(fake.calls).toHaveLength(1)
      expect(summary.errors.at(-1)).toContain('could not be verified')
    })
  })
})

describe('CI-C3-01: closed-PR reruns and decision-time run re-checks', () => {
  const closed = closedPr(7)

  it('keeps a closed PR run without a valid attempt number or start time', () => {
    expect(runDisposition(prRun(1, 7), closed, context)).toBe('closed')
    for (const overrides of [
      { run_attempt: 2, run_started_at: undefined },
      { run_attempt: 2, run_started_at: null },
      { run_attempt: 1, run_started_at: null },
      { run_attempt: undefined },
      { run_attempt: null },
      { run_attempt: 0 },
      { run_attempt: '1' }
    ]) {
      expect(
        runDisposition(prRun(1, 7, overrides), closed, context),
        JSON.stringify(overrides)
      ).toBeNull()
    }
  })

  const rerun = { run_attempt: 2, run_started_at: '2026-12-05T10:30:00Z' }
  const rerunUnstarted = { run_attempt: 2, run_started_at: null }

  it.each([
    ['rerun after the close', rerun],
    ['rerun without a start time', rerunUnstarted]
  ])('skips a sweep cancellation when the fresh run shows a %s', async (_label, fresh) => {
    const fake = fakeGithub({
      prs: { 7: closed },
      runs: [prRun(100, 7)],
      runViews: { 100: [prRun(100, 7, fresh)] }
    })
    const { summary, core } = await sweep(fake)
    expect(fake.named('getWorkflowRun').map((call) => call.params.run_id)).toEqual([100])
    expect(fake.named('cancelWorkflowRun')).toEqual([])
    expect(summary).toMatchObject({ cancelled: [], runLookups: 1 })
    expect(core.lines.info).toContain(
      'PR #7 or its run 100 changed or could not be re-checked; skipping'
    )
  })

  it('skips a fast-path cancellation when the run was rerun after discovery', async () => {
    const fake = fakeGithub({
      prs: { 7: closed },
      groups: { 'pr-checks-7': [{ run_id: 100 }] },
      runs: [prRun(100, 7)],
      runViews: { 100: [prRun(100, 7), prRun(100, 7, rerun)] }
    })
    const { summary } = await sweep(fake, { prNumber: 7, closed: true })
    expect(fake.named('getWorkflowRun')).toHaveLength(2)
    expect(summary.cancelled).toEqual([])
  })

  it.each([404, 500])('skips a cancellation when the re-check answers %i', async (status) => {
    const fake = fakeGithub({
      prs: { 7: closed },
      runs: [prRun(100, 7)],
      failures: { getWorkflowRun: () => status }
    })
    const { summary } = await sweep(fake)
    expect(fake.named('cancelWorkflowRun')).toEqual([])
    expect(fake.named('pulls.get')).toHaveLength(1)
    expect(summary.runLookups).toBe(1)
    expect(summary.errors).toEqual(status === 500 ? ['Run 100 re-check failed (500)'] : [])
  })

  it('counts re-checks against their own cap and defers the rest', async () => {
    const fake = fakeGithub({
      prs: { 7: closed },
      runs: [prRun(100, 7), prRun(101, 7, { status: 'queued' })]
    })
    const { summary } = await sweep(fake, { limits: { maxRunLookups: 1 } })
    expect(fake.named('getWorkflowRun')).toHaveLength(1)
    expect(summary).toMatchObject({ runLookups: 1, cancelled: [101], deferred: 1 })
  })
})
