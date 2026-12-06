import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import {
  main,
  prNumberFromCacheRef,
  runDisposition,
  TARGETS
} from '../../../../.github/scripts/clean-obsolete-pr-work.mjs'
import {
  MUTATIONS,
  NEW_SHA,
  OLD_SHA,
  REPO_ID,
  cache,
  closedPr,
  evaluateTemplate,
  fakeCore,
  fakeGithub,
  idOf,
  openPr,
  prRun,
  sweep
} from './obsolete-pr-work-fakes.mjs'

const projectDir = resolve(import.meta.dirname, '../../../..')

// What a pull_request run of PR 1234 sees when GitHub evaluates its concurrency group.
const PR_EVENT = {
  github: {
    event_name: 'pull_request',
    event: { pull_request: { number: 1234 } },
    ref: 'refs/pull/1234/merge',
    sha: NEW_SHA,
    run_id: 987654321
  },
  inputs: {}
}

describe('prNumberFromCacheRef', () => {
  it('accepts only refs/pull/<positive number>/merge', () => {
    expect(prNumberFromCacheRef('refs/pull/123/merge')).toBe(123)
    const refs = `refs/pull/123/head refs/pull/0/merge refs/pull/123/merge/extra xrefs/pull/123/merge
      refs/heads/refs/pull/1/merge refs/pull/99999999999999999999/merge refs/pull/-1/merge refs/heads/main`
    for (const ref of [...refs.split(/\s+/), undefined, 123]) {
      expect(prNumberFromCacheRef(ref)).toBeNull()
    }
  })
})

describe('runDisposition', () => {
  const dispose = (run, pr) =>
    runDisposition(run, pr, { repoId: REPO_ID, fullName: 'o/r', path: run.path })

  it('cancels only pull_request runs, whatever the PR state', () => {
    for (const event of ['push', 'schedule', 'merge_group', 'release', 'workflow_dispatch']) {
      expect(dispose(prRun(1, 7, { event }), openPr(7))).toBeNull()
      expect(dispose(prRun(1, 7, { event }), closedPr(7))).toBeNull()
    }
  })

  it('marks an open PR run superseded only when the head moved', () => {
    expect(dispose(prRun(1, 7), openPr(7))).toBe('superseded')
    expect(dispose(prRun(1, 7, { head_sha: NEW_SHA }), openPr(7))).toBeNull()
  })

  it('marks runs of an unmerged closed PR obsolete only when started before the close', () => {
    expect(dispose(prRun(1, 7), closedPr(7))).toBe('closed')
    expect(dispose(prRun(1, 7, { created_at: '2026-12-05T11:00:00Z' }), closedPr(7))).toBeNull()
    expect(dispose(prRun(1, 7), closedPr(7, { merged: true }))).toBeNull()
    expect(dispose(prRun(1, 7), closedPr(7, { closedAt: 'garbage' }))).toBeNull()
  })

  it('skips runs it cannot tie to the PR head or to a target workflow', () => {
    const pr = openPr(7)
    for (const overrides of [
      { path: '.github/workflows/release-cut.yml' },
      { status: 'completed' },
      { status: undefined },
      { status: 'unknown' },
      { head_sha: 'short' },
      { head_branch: 'other' },
      { head_repository: { full_name: 'fork/r' } }
    ]) {
      expect(dispose(prRun(1, 7, overrides), pr), JSON.stringify(overrides)).toBeNull()
    }
    expect(dispose(prRun(1, 7), { ...pr, head: { ...pr.head, repo: null } })).toBeNull()
    expect(dispose(prRun(1, 7), openPr(7, { sha: 'not-a-sha' }))).toBeNull()
    expect(dispose(prRun(1, 7), { ...openPr(7), state: 'draft' })).toBeNull()
  })
})

describe('scheduled sweep: caches', () => {
  it('deletes caches by id only for PRs a fresh lookup proves closed', async () => {
    const fake = fakeGithub({
      prs: { 1: closedPr(1), 2: openPr(2), 3: closedPr(3, { merged: true }) },
      caches: [
        cache(11, 'refs/pull/1/merge'),
        cache(12, 'refs/pull/1/merge'),
        cache(21, 'refs/pull/2/merge'),
        cache(31, 'refs/pull/3/merge'),
        cache(41, 'refs/heads/feature'),
        cache(51, 'refs/pull/5/head'),
        cache(61, 'refs/tags/v1')
      ]
    })
    const { summary } = await sweep(fake)
    expect(fake.named('deleteActionsCacheById').map((call) => call.params.cache_id)).toEqual([
      11, 12, 31
    ])
    expect(fake.named('pulls.get').map((call) => call.params.pull_number)).toEqual([1, 2, 3])
    expect(summary.deleted).toEqual([11, 12, 31])
    expect(summary.errors).toEqual([])
  })

  it('treats 404, API errors and unexpected lookups as skip, never as closed', async () => {
    const fake = fakeGithub({
      prs: {
        2: { ...closedPr(2), number: 99 },
        3: { ...closedPr(3), state: 'unknown' },
        4: closedPr(4)
      },
      caches: [1, 2, 3, 4, 5].map((n) => cache(n * 10, `refs/pull/${n}/merge`)),
      failures: { 'pulls.get': ({ pull_number }) => (pull_number === 4 ? 500 : 0) }
    })
    const { summary, core } = await sweep(fake)
    expect(fake.named('deleteActionsCacheById')).toEqual([])
    expect(summary.errors).toEqual(['PR #4 lookup failed (500)'])
    expect(core.lines.info).toContain('PR #1 could not be verified; skipping')
  })

  it('stops calling the API after a rate limit or permission error', async () => {
    const fake = fakeGithub({
      prs: { 1: closedPr(1), 2: closedPr(2), 3: closedPr(3) },
      caches: [1, 2, 3].map((n) => cache(n, `refs/pull/${n}/merge`)),
      failures: { 'pulls.get': ({ pull_number }) => (pull_number === 1 ? 429 : 0) }
    })
    const { summary } = await sweep(fake)
    expect(fake.named('pulls.get')).toHaveLength(1)
    expect(fake.named('deleteActionsCacheById')).toEqual([])
    expect(summary.errors).toEqual(['PR #1 lookup failed (429)'])
  })

  it('makes no run or PR calls when cache listing fails, and reports it', async () => {
    const fake = fakeGithub({ failures: { getActionsCacheList: () => 403 } })
    const { summary } = await sweep(fake)
    expect(fake.calls.map((call) => call.name)).toEqual(['getActionsCacheList'])
    expect(summary.errors).toEqual(['Cache listing failed (403)'])
  })
})

describe('scheduled sweep: runs', () => {
  it('cancels mapped superseded runs and skips forks, ambiguous and non-target runs', async () => {
    const fake = fakeGithub({
      prs: { 7: openPr(7), 8: openPr(8) },
      runs: [
        prRun(100, 7),
        prRun(101, 7, { head_sha: NEW_SHA, status: 'queued' }),
        prRun(102, 9, { pull_requests: [], head_repository: { full_name: 'fork/r' } }),
        prRun(103, 8, {
          pull_requests: [
            { number: 8, base: { repo: { id: REPO_ID } } },
            { number: 9, base: { repo: { id: REPO_ID } } }
          ]
        }),
        prRun(104, 8, {
          pull_requests: [
            { number: 8, base: { repo: { id: idOf('x/r') } }, head: { repo: { id: REPO_ID } } }
          ]
        }),
        prRun(105, 8, { path: '.github/workflows/ci-closed-pr-caches.yml' }),
        prRun(106, 8, { event: 'push' })
      ]
    })
    const { summary } = await sweep(fake)
    const listed = fake.named('listWorkflowRunsForRepo').map(({ params }) => params)
    expect(listed.map((params) => `${params.event}:${params.status}`).join()).toBe(
      'pull_request:queued,pull_request:in_progress,pull_request:pending,pull_request:waiting,' +
        'pull_request:requested'
    )
    // One lookup for PR 7, one more right before cancelling run 100.
    expect(fake.named('pulls.get').map((call) => call.params.pull_number)).toEqual([7, 7])
    expect(fake.named('cancelWorkflowRun').map((call) => call.params.run_id)).toEqual([100])
    expect(summary.cancelled).toEqual([100])
  })

  it('looks a PR up once for its caches and once more right before each cancellation', async () => {
    const fake = fakeGithub({
      prs: { 7: closedPr(7) },
      caches: [1, 2, 3].map((id) => cache(id, 'refs/pull/7/merge')),
      runs: ['in_progress', 'queued', 'waiting'].map((status, i) => prRun(100 + i, 7, { status }))
    })
    const { summary } = await sweep(fake)
    expect(fake.named('pulls.get')).toHaveLength(4)
    expect(summary.deleted).toEqual([1, 2, 3])
    expect(summary.cancelled.toSorted()).toEqual([100, 101, 102])
  })

  it('treats an already finished run (409) as nothing to do', async () => {
    const fake = fakeGithub({
      prs: { 7: openPr(7) },
      runs: [prRun(100, 7)],
      failures: { cancelWorkflowRun: () => 409 }
    })
    const { summary } = await sweep(fake)
    expect(summary.cancelled).toEqual([])
    expect(summary.errors).toEqual([])
  })
})

describe('caps', () => {
  it('stops deleting and cancelling at the per-run caps and reports the rest as deferred', async () => {
    const fake = fakeGithub({
      prs: { 1: closedPr(1), 2: closedPr(2), 7: openPr(7) },
      caches: [1, 2, 3]
        .map((id) => cache(id, 'refs/pull/1/merge'))
        .concat(cache(4, 'refs/pull/2/merge')),
      runs: [prRun(100, 7), prRun(101, 7, { status: 'queued' })]
    })
    const { summary, core } = await sweep(fake, {
      limits: { maxPrLookups: 10, maxHeadResolves: 1, maxCacheDeletions: 2, maxRunCancellations: 1 }
    })
    expect(fake.named('deleteActionsCacheById')).toHaveLength(2)
    expect(fake.named('cancelWorkflowRun')).toHaveLength(1)
    expect(summary.deferred).toBe(3)
    expect(core.lines.warning.at(-1)).toContain('3 item(s) exceeded')
  })

  it('checks one window of PRs per sweep, oldest first in slot 0', async () => {
    const fake = fakeGithub({
      prs: { 3: closedPr(3), 5: closedPr(5), 9: closedPr(9) },
      caches: [9, 5, 3].map((n) => cache(n, `refs/pull/${n}/merge`))
    })
    const { summary } = await sweep(fake, {
      limits: { maxPrLookups: 4, maxHeadResolves: 1, maxRunCancellations: 1 }
    })
    expect(fake.named('pulls.get').map((call) => call.params.pull_number)).toEqual([3, 5])
    expect(summary.deferred).toBe(1)
  })

  it('stops looking PRs up once both mutation caps are full', async () => {
    const fake = fakeGithub({
      prs: { 1: closedPr(1), 2: closedPr(2) },
      caches: [cache(1, 'refs/pull/1/merge'), cache(2, 'refs/pull/2/merge')]
    })
    await sweep(fake, {
      limits: { maxPrLookups: 10, maxHeadResolves: 0, maxCacheDeletions: 1, maxRunCancellations: 0 }
    })
    expect(fake.named('pulls.get')).toHaveLength(1)
  })
})

describe('dry run', () => {
  it('reports the same plan with zero mutating calls', async () => {
    const world = () => ({
      prs: { 1: closedPr(1), 7: openPr(7) },
      caches: [cache(1, 'refs/pull/1/merge')],
      runs: [prRun(100, 7)]
    })
    const live = fakeGithub(world())
    const dry = fakeGithub(world())
    const { summary: liveSummary } = await sweep(live)
    const { summary: drySummary } = await sweep(dry, { dryRun: true })
    expect(dry.calls.filter((call) => MUTATIONS.has(call.name))).toEqual([])
    expect(live.calls.filter((call) => MUTATIONS.has(call.name))).toHaveLength(2)
    expect(drySummary).toMatchObject({ cancelled: [100], deleted: [1], dryRun: true })
    expect(liveSummary).toMatchObject({ cancelled: [100], deleted: [1], dryRun: false })
  })
})

describe('same-repo pull_request fast path', () => {
  const groups = {
    'pr-checks-7': [{ run_id: 100 }],
    'mobile-7': [{ run_id: 101 }, { run_id: 102, job_id: 5 }]
  }

  it('on close, cancels runs mapped through concurrency groups and deletes only that ref', async () => {
    const fake = fakeGithub({
      prs: { 7: closedPr(7) },
      groups,
      runs: [
        prRun(100, 7, { pull_requests: [] }),
        prRun(101, 7, { path: '.github/workflows/mobile.yml' })
      ],
      caches: [cache(1, 'refs/pull/7/merge'), cache(2, 'refs/pull/8/merge')]
    })
    const { summary } = await sweep(fake, { prNumber: 7, closed: true })
    expect(fake.named('concurrencyGroup')).toHaveLength(TARGETS.length)
    expect(fake.named('getActionsCacheList')[0].params.ref).toBe('refs/pull/7/merge')
    // Discovery, then a decision-time re-check right before each cancellation.
    expect(fake.named('getWorkflowRun').map((call) => call.params.run_id)).toEqual([
      100, 101, 100, 101
    ])
    expect(fake.named('listWorkflowRunsForRepo')).toEqual([])
    expect(fake.named('pulls.get')).toHaveLength(3)
    expect(summary.cancelled).toEqual([100, 101])
    expect(summary.deleted).toEqual([1])
  })

  it('on synchronize, cancels only superseded runs and never touches caches', async () => {
    const fake = fakeGithub({
      prs: { 7: openPr(7) },
      groups,
      runs: [
        prRun(100, 7),
        prRun(101, 7, { path: '.github/workflows/mobile.yml', head_sha: NEW_SHA })
      ],
      caches: [cache(1, 'refs/pull/7/merge')]
    })
    const { summary } = await sweep(fake, { prNumber: 7 })
    expect(fake.named('getActionsCacheList')).toEqual([])
    expect(summary.cancelled).toEqual([100])
  })

  it('keeps everything when the PR was reopened before the close handler ran', async () => {
    const fake = fakeGithub({
      prs: { 7: openPr(7, { sha: OLD_SHA }) },
      groups,
      runs: [prRun(100, 7)],
      caches: [cache(1, 'refs/pull/7/merge')]
    })
    const { summary } = await sweep(fake, { prNumber: 7, closed: true })
    expect(fake.calls.filter((call) => MUTATIONS.has(call.name))).toEqual([])
    expect(summary).toMatchObject({ cancelled: [], deleted: [] })
  })

  it('skips the PR lookup entirely when no group has a member', async () => {
    const fake = fakeGithub({ prs: { 7: openPr(7) } })
    await sweep(fake, { prNumber: 7 })
    expect(fake.named('pulls.get')).toEqual([])
  })
})

describe('main', () => {
  const run = async (payload, eventName = 'pull_request', env = {}) => {
    const fake = fakeGithub({ prs: { 7: closedPr(7) }, caches: [cache(1, 'refs/pull/7/merge')] })
    const core = fakeCore()
    const context = { eventName, payload, repo: { owner: 'o', repo: 'r' } }
    return { fake, core, summary: await main({ github: fake.github, context, core, env }) }
  }
  const closing = (pr) => ({
    action: 'closed',
    pull_request: { number: 7, head: { repo: { full_name: 'o/r' } }, ...pr }
  })

  it('ignores fork PR events without any API call', async () => {
    const { fake, summary } = await run(closing({ head: { repo: { full_name: 'fork/r' } } }))
    expect(fake.calls).toEqual([])
    expect(summary).toBeNull()
  })

  it('fails on a same-repo event without a usable PR number', async () => {
    const { fake, core } = await run(closing({ number: '7' }))
    expect(fake.calls).toEqual([])
    expect(core.lines.setFailed).toEqual(['Missing PR number'])
  })

  it('runs the fast path for same-repo events', async () => {
    const { fake, summary } = await run(closing({ merged: false }))
    expect(fake.named('concurrencyGroup')).toHaveLength(TARGETS.length)
    expect(summary.deleted).toEqual([1])
  })

  it('skips run discovery for a merged PR but still cleans its caches', async () => {
    const { fake, summary } = await run(closing({ merged: true }))
    expect(fake.named('concurrencyGroup')).toEqual([])
    expect(summary.deleted).toEqual([1])
  })

  it('honours DRY_RUN only for manual dispatches', async () => {
    expect((await run({}, 'workflow_dispatch', { DRY_RUN: 'true' })).summary.dryRun).toBe(true)
    expect((await run({}, 'workflow_dispatch', { DRY_RUN: 'false' })).summary.dryRun).toBe(false)
    expect((await run({}, 'schedule', { DRY_RUN: 'true' })).summary.dryRun).toBe(false)
  })

  it('fails the job when the cleanup hit errors', async () => {
    const fake = fakeGithub({ failures: { getActionsCacheList: () => 500 } })
    const core = fakeCore()
    const context = { eventName: 'schedule', payload: {}, repo: { owner: 'o', repo: 'r' } }
    await main({ github: fake.github, context, core, env: {} })
    expect(core.lines.setFailed).toEqual([
      'Obsolete PR cleanup incomplete (1 error(s)): Cache listing failed (500)'
    ])
  })
})

describe('workflow wiring', () => {
  const workflowPath = join(projectDir, '.github/workflows/ci-closed-pr-caches.yml')
  const source = readFileSync(workflowPath, 'utf8')
  const workflow = parse(source)
  const job = workflow.jobs.clean

  it('uses no privileged PR triggers and gates the PR fast path to same-repo branches', () => {
    expect(Object.keys(workflow.on).toSorted().join()).toBe(
      'pull_request,schedule,workflow_dispatch'
    )
    const code = source.replace(/^\s*#.*$/gm, '')
    expect(code).not.toMatch(/pull_request_target|workflow_run/)
    expect(workflow.on.pull_request.types).toEqual(['synchronize', 'closed'])
    expect(job.if).toBe(
      "github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository"
    )
  })

  it('keeps least privilege, pins actions by SHA and never cancels a sweep mid-way', () => {
    const permissions = { actions: 'write', contents: 'read', 'pull-requests': 'read' }
    expect(workflow.permissions).toEqual(permissions)
    expect(workflow.concurrency['cancel-in-progress']).toBe(false)
    for (const step of job.steps.filter((candidate) => candidate.uses)) {
      expect(step.uses).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/)
    }
    expect(job.steps[0].with['persist-credentials']).toBe(false)
  })

  it('skips the script step only for PR events, so a sweep without it fails', () => {
    const step = job.steps.find((candidate) => candidate.with?.script)
    expect(step.if).toBe(
      "github.event_name != 'pull_request' || hashFiles('.github/scripts/clean-obsolete-pr-work.mjs') != ''"
    )
  })

  it('passes no PR-controlled expression into the script', () => {
    const script = job.steps.find((step) => step.with?.script).with.script
    expect(script).not.toContain('${{')
  })

  it('targets workflows that exist and run on pull_request with the mapped concurrency group', () => {
    // Event-time cancellation assumes each group belongs to exactly one target workflow and back.
    expect(new Set(TARGETS.map(([file]) => file)).size).toBe(TARGETS.length)
    expect(new Set(TARGETS.map(([, group]) => group(1234))).size).toBe(TARGETS.length)
    for (const [file, group] of TARGETS) {
      const path = join(projectDir, '.github/workflows', file)
      expect(existsSync(path), file).toBe(true)
      const target = parse(readFileSync(path, 'utf8'))
      expect(Object.keys(target.on), file).toContain('pull_request')
      // The fast path queries group(n) by name, so the whole group a PR run gets must match it.
      expect(evaluateTemplate(target.concurrency.group, PR_EVENT), file).toBe(group(1234))
    }
  })
})
