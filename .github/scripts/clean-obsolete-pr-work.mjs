// Cancels pull_request runs that a newer push or an unmerged close made obsolete, and deletes caches
// scoped to closed PRs' merge refs. Fail-closed: every mutation needs a fresh pulls.get proving the PR
// is closed (or moved to a newer head); lookup errors, 404s and unmappable runs are skipped.

// Workflows whose PR runs may be cancelled, keyed by the concurrency group each derives from the PR number.
export const TARGETS = Object.freeze([
  ['pr.yml', (n) => `pr-checks-${n}`],
  ['dependency-security.yml', (n) => `dependency-security-${n}`],
  ['node-server-tests.yml', (n) => `node-server-${n}`],
  ['mobile.yml', (n) => `mobile-${n}`],
  ['computer-e2e.yml', (n) => `computer-e2e-${n}`],
  ['computer-task-benchmark.yml', (n) => `computer-task-benchmark-${n}`],
  ['computer-macos-native.yml', (n) => `computer-macos-native-${n}`],
  ['performance-contracts.yml', (n) => `performance-contracts-${n}`],
  ['pr-test-loc.yml', (n) => `pr-test-loc-${n}`],
  ['windows-typecheck-parity.yml', (n) => `windows-typecheck-parity-${n}`],
  ['docs.yml', (n) => `docs-pr-${n}`],
  ['cloud-verify.yml', (n) => `cloud-verify-refs/pull/${n}/merge`],
  ['win-orcad-serve-switch-e2e.yml', (n) => `win-orcad-serve-switch-e2e-${n}`],
  ['pi-provider-runtime.yml', (n) => `pi-provider-runtime-${n}`],
  ['zcode-credential-contract.yml', (n) => `coding-plan-contract-${n}-credentials`],
  ['ci-cache-warmup-platforms.yml', (n) => `ci-cache-warmup-platforms-${n}`],
  ['pi-owner-runtime.yml', (n) => `pi-owner-runtime-${n}`],
  ['ci-cache-warmup.yml', (n) => `ci-cache-warmup-${n}`]
])

const TARGET_PATHS = new Set(TARGETS.map(([workflow]) => `.github/workflows/${String(workflow)}`))

// GITHUB_TOKEN gets ~1,000 requests/hour per repo, so every attempted call counts against a cap and the
// rest waits for the next sweep. pulls.get/pulls.list lookups split into fork/closed run mapping
// (maxHeadResolves), one fresh lookup per cancellation (maxRunCancellations), and the remaining window
// of PRs a sweep checks; open-PR hint pages are only fetched when candidates exceed that window.
export const DEFAULT_LIMITS = Object.freeze({
  maxPrLookups: 150,
  maxHeadResolves: 20,
  maxRunCancellations: 30,
  maxCacheDeletions: 100,
  maxOpenPrPages: 15
})

const ACTIVE_RUN_STATUSES = ['queued', 'in_progress', 'pending', 'waiting']
const SHA = /^[0-9a-f]{40}$/
const PR_CACHE_REF = /^refs\/pull\/(\d+)\/merge$/
const CONCURRENCY_API_VERSION = '2026-03-10'
const HOUR_MS = 3_600_000
const HEAD_PAGE = 10

const isPositiveInt = (value) => Number.isSafeInteger(value) && value > 0

export function prNumberFromCacheRef(ref) {
  const match = typeof ref === 'string' ? PR_CACHE_REF.exec(ref) : null
  const number = match ? Number(match[1]) : Number.NaN
  return isPositiveInt(number) ? number : null
}

// 'superseded' | 'closed' | null, judged against a freshly fetched PR; anything unexpected is null.
export function runDisposition(run, pr) {
  if (
    run?.event !== 'pull_request' ||
    !TARGET_PATHS.has(run.path) ||
    run.status === 'completed' ||
    !SHA.test(run.head_sha ?? '') ||
    typeof pr?.head?.repo?.full_name !== 'string' ||
    run.head_repository?.full_name !== pr.head.repo.full_name ||
    run.head_branch !== pr.head.ref
  ) {
    return null
  }
  if (pr.state === 'open') {
    return SHA.test(pr.head.sha ?? '') && run.head_sha !== pr.head.sha ? 'superseded' : null
  }
  // Merged PRs keep their runs; runs started after the close belong to a reopen or to close handlers.
  const closedAt = Date.parse(pr.closed_at)
  const createdAt = Date.parse(run.created_at)
  return pr.state === 'closed' &&
    pr.merged_at === null &&
    Number.isFinite(closedAt) &&
    Number.isFinite(createdAt) &&
    createdAt <= closedAt
    ? 'closed'
    : null
}

// Open PRs list their runs; closed and fork PRs' runs carry an empty array and need resolveHead.
function sweepRunPrNumber(run) {
  const entries = Array.isArray(run.pull_requests) ? run.pull_requests : []
  if (entries.length !== 1) {
    return null
  }
  const [entry] = entries
  return isPositiveInt(entry?.number) &&
    entry.base?.repo?.id !== undefined &&
    entry.base.repo.id === run.repository?.id
    ? entry.number
    : null
}

// owner:branch for pulls.list({ head }); null when the head repo is gone or the run lacks a branch.
function headLabel(run) {
  const login = run.head_repository?.owner?.login
  const fullName = run.head_repository?.full_name
  const branch = run.head_branch
  return typeof login === 'string' &&
    typeof fullName === 'string' &&
    fullName.startsWith(`${login}/`) &&
    typeof branch === 'string' &&
    branch !== ''
    ? `${login}:${branch}`
    : null
}

// Splits a sorted list into ceil(length / window) chunks and puts chunk (slot mod count) first, so while
// the list is unchanged every entry leads a sweep within that many hourly slots. Entries only leave the
// list once a sweep cleaned them up, which is itself progress.
export function rotateWindow(list, window, slot) {
  const chunks = Math.ceil(list.length / window)
  if (chunks <= 1) {
    return list
  }
  const start = (slot % chunks) * window
  return [...list.slice(start), ...list.slice(0, start)]
}

const wellFormedMember = (member) =>
  member !== null &&
  typeof member === 'object' &&
  (member.job_id !== undefined || isPositiveInt(member.run_id))

// prNumber selects the fast path for one PR (closed: its caches too; findRuns: its group runs).
export async function cleanObsoletePrWork({ github, core, owner, repo, ...options }) {
  const { prNumber = null, closed = false, findRuns = true, dryRun = false } = options
  const limits = { ...DEFAULT_LIMITS, ...options.limits }
  const slot = Math.floor((options.now ?? Date.now()) / HOUR_MS)
  const summary = { cancelled: [], deleted: [], deferred: 0, errors: [], dryRun }
  Object.assign(summary, { lookups: 0, cancelAttempts: 0, deleteAttempts: 0, openHintPages: 0 })
  let halted = false
  const report = (message) => {
    summary.errors.push(message)
    core.error(message)
  }
  // One API call; ignored statuses, failures and calls after a halt all yield null, so callers skip.
  const call = async (detail, request, ignore = [404]) => {
    if (halted) {
      return null
    }
    try {
      return await request()
    } catch (error) {
      if (!ignore.includes(error?.status)) {
        report(`${detail} failed (${error?.status ?? 'request error'})`)
        // Rate limits and missing permissions apply to every later call, so stop rather than hammer.
        halted ||= error?.status === 403 || error?.status === 429
      }
      return null
    }
  }
  // Every attempted lookup counts against maxPrLookups, whatever the API answers.
  const lookup = (detail, request) => {
    if (halted || summary.lookups >= limits.maxPrLookups) {
      return null
    }
    summary.lookups += 1
    return call(detail, request)
  }
  const fetchPr = async (number) => {
    const response = await lookup(`PR #${number} lookup`, () =>
      github.rest.pulls.get({ owner, repo, pull_number: number })
    )
    const pr = response?.status === 200 ? response.data : null
    return pr?.number === number && (pr.state === 'open' || pr.state === 'closed') ? pr : null
  }
  // Every attempted mutation counts against its cap, whatever the API answers.
  const mutate = async (done, attempts, cap, id, what, request, ignore) => {
    if (summary[attempts] >= cap) {
      summary.deferred += 1
      return
    }
    if (halted) {
      return
    }
    summary[attempts] += 1
    core.info(`${dryRun ? 'Would ' : ''}${what}`)
    if (dryRun || (await call(what, request, ignore))) {
      done.push(id)
    }
  }
  const work = new Map()
  const entryFor = (number) => {
    if (!work.has(number)) {
      work.set(number, { caches: new Map(), runs: new Map() })
    }
    return work.get(number)
  }

  // Phase 1: read-only discovery, grouped by PR number.
  if (prNumber === null || closed) {
    const ref = prNumber === null ? {} : { ref: `refs/pull/${prNumber}/merge` }
    const caches = await call('Cache listing', () =>
      github.paginate(github.rest.actions.getActionsCacheList, {
        owner,
        repo,
        per_page: 100,
        ...ref
      })
    )
    for (const cache of caches ?? []) {
      const number = prNumberFromCacheRef(cache?.ref)
      if (number && (prNumber === null || number === prNumber) && isPositiveInt(cache.id)) {
        entryFor(number).caches.set(cache.id, cache)
      }
    }
  }
  if (prNumber === null) {
    const unresolved = new Map()
    for (const status of ACTIVE_RUN_STATUSES) {
      const runs = await call(`Listing ${status} runs`, () =>
        github.paginate(github.rest.actions.listWorkflowRunsForRepo, {
          owner,
          repo,
          event: 'pull_request',
          status,
          per_page: 100
        })
      )
      for (const run of runs ?? []) {
        if (
          run?.event !== 'pull_request' ||
          !TARGET_PATHS.has(run.path) ||
          !isPositiveInt(run.id)
        ) {
          continue
        }
        const number = sweepRunPrNumber(run)
        const label = run.pull_requests?.length === 0 ? headLabel(run) : null
        if (number) {
          entryFor(number).runs.set(run.id, run)
        } else if (label) {
          unresolved.set(label, [...(unresolved.get(label) ?? []), run])
        }
      }
    }
    // Closed and fork PR runs: map owner:branch to exactly one PR of this repo, or leave them alone.
    const labels = rotateWindow([...unresolved.keys()].sort(), limits.maxHeadResolves, slot)
    for (const [index, label] of labels.entries()) {
      if (index >= limits.maxHeadResolves) {
        summary.deferred += labels.length - index
        break
      }
      const [first] = unresolved.get(label)
      const response = await lookup(`Head lookup for run ${first.id}`, () =>
        github.rest.pulls.list({ owner, repo, state: 'all', head: label, per_page: HEAD_PAGE })
      )
      const listed = Array.isArray(response?.data) ? response.data : []
      const matches = listed.filter(
        (pr) =>
          isPositiveInt(pr?.number) &&
          pr.head?.repo?.full_name === first.head_repository.full_name &&
          pr.head.ref === first.head_branch &&
          pr.base?.repo?.full_name === `${owner}/${repo}`
      )
      // A full page may hide more PRs from the same branch, so it counts as ambiguous too.
      if (matches.length === 1 && listed.length < HEAD_PAGE) {
        for (const run of unresolved.get(label)) {
          entryFor(matches[0].number).runs.set(run.id, run)
        }
      }
    }
  } else if (findRuns) {
    // Concurrency groups name the PR number, so they map closed and superseded runs exactly.
    const { runs } = entryFor(prNumber)
    for (const [, group] of TARGETS) {
      const name = group(prNumber)
      const response = await call(`Concurrency group ${name}`, () =>
        github.request('GET /repos/{owner}/{repo}/actions/concurrency_groups/{name}', {
          owner,
          repo,
          name,
          headers: { 'X-GitHub-Api-Version': CONCURRENCY_API_VERSION }
        })
      )
      if (!response) {
        continue
      }
      const members = response.data?.group_name === name ? response.data.group_members : null
      // A malformed success is an API anomaly: surface it and cancel nothing from that group.
      if (!Array.isArray(members) || !members.every(wellFormedMember)) {
        report(`Malformed concurrency group response for ${name}; skipped`)
        continue
      }
      // Job-level members belong to release/manual jobs, never to whole PR runs.
      for (const { run_id: id, job_id: job } of members) {
        if (job === undefined && !runs.has(id)) {
          const run = await call(`Run ${id} lookup`, () =>
            github.rest.actions.getWorkflowRun({ owner, repo, run_id: id })
          )
          if (run?.data?.id === id) {
            runs.set(id, run.data)
          }
        }
      }
    }
  }

  // Phase 2: check a rotating window of PRs; closed-PR candidates come first when the open list is known.
  const window = Math.max(
    1,
    limits.maxPrLookups - limits.maxHeadResolves - limits.maxRunCancellations
  )
  let ordered = [...work.keys()]
    .filter((number) => work.get(number).caches.size > 0 || work.get(number).runs.size > 0)
    .sort((a, b) => a - b)
  if (prNumber === null && ordered.length > window) {
    // A hint only orders work; deletion still needs the fresh lookup below. Truncation is harmless.
    const listed = await call('Open PR listing', () =>
      github.paginate(
        github.rest.pulls.list,
        { owner, repo, state: 'open', per_page: 100 },
        (response, done) => {
          summary.openHintPages += 1
          if (summary.openHintPages >= limits.maxOpenPrPages) {
            done()
          }
          return response.data
        }
      )
    )
    const open = new Set((listed ?? []).map((pr) => pr?.number))
    // Open PRs with only caches have nothing to clean, so the hint drops them.
    const first = ordered.filter((number) => !open.has(number))
    const rest = ordered.filter((number) => open.has(number) && work.get(number).runs.size > 0)
    ordered = [...rotateWindow(first, window, slot), ...rotateWindow(rest, window, slot)]
  }
  for (const [index, number] of ordered.entries()) {
    const capsFull =
      summary.cancelAttempts >= limits.maxRunCancellations &&
      summary.deleteAttempts >= limits.maxCacheDeletions
    if (halted || capsFull || index >= window) {
      summary.deferred += halted ? 0 : ordered.length - index
      break
    }
    // A 404 or any failed lookup is never treated as closed.
    const pr = await fetchPr(number)
    if (!pr) {
      core.info(`PR #${number} could not be verified; skipping`)
      continue
    }
    const { caches, runs } = work.get(number)
    for (const cache of pr.state === 'closed' ? caches.values() : []) {
      await mutate(
        summary.deleted,
        'deleteAttempts',
        limits.maxCacheDeletions,
        cache.id,
        `delete closed PR #${number} cache ${cache.id} (${cache.size_in_bytes ?? 0} B)`,
        () => github.rest.actions.deleteActionsCacheById({ owner, repo, cache_id: cache.id })
      )
    }
    for (const run of runs.values()) {
      if (!runDisposition(run, pr)) {
        continue
      }
      if (summary.cancelAttempts >= limits.maxRunCancellations) {
        summary.deferred += 1
        continue
      }
      // Decision-time freshness: a reopen or push during this batch must not cancel a current run.
      const fresh = await fetchPr(number)
      const reason = fresh && runDisposition(run, fresh)
      if (!reason) {
        core.info(`PR #${number} changed before run ${run.id} could be cancelled; skipping`)
        continue
      }
      // 409: the run already finished.
      await mutate(
        summary.cancelled,
        'cancelAttempts',
        limits.maxRunCancellations,
        run.id,
        `cancel ${reason} PR #${number} run ${run.id} (${run.path})`,
        () => github.rest.actions.cancelWorkflowRun({ owner, repo, run_id: run.id }),
        [404, 409]
      )
    }
  }

  core.info(
    `${dryRun ? 'Dry run: ' : ''}${summary.cancelled.length} run(s) cancelled, ` +
      `${summary.deleted.length} cache(s) deleted, ${summary.lookups} PR lookup(s), ` +
      `${summary.openHintPages} open-PR hint page(s)`
  )
  if (summary.deferred > 0) {
    core.warning(`${summary.deferred} item(s) exceeded this run's caps; left for the next sweep`)
  }
  return summary
}

// Entry point for actions/github-script. Only the PR number is read from the event payload.
export async function main({ github, context, core, env = process.env }) {
  const { owner, repo } = context.repo
  const dryRun = context.eventName === 'workflow_dispatch' && env.DRY_RUN === 'true'
  const options = { github, core, owner, repo, dryRun }
  if (context.eventName === 'pull_request') {
    const pr = context.payload?.pull_request
    if (pr?.head?.repo?.full_name !== `${owner}/${repo}`) {
      core.info('Fork PR events get a read-only token; the scheduled sweep covers them')
      return null
    }
    if (!isPositiveInt(pr.number)) {
      core.setFailed('Missing PR number')
      return null
    }
    const closed = context.payload.action === 'closed'
    // Merged PRs keep their runs, so skip the per-workflow group queries; the lookup still decides caches.
    Object.assign(options, {
      prNumber: pr.number,
      closed,
      findRuns: !(closed && pr.merged === true)
    })
  }
  const summary = await cleanObsoletePrWork(options)
  if (summary.errors.length > 0) {
    core.setFailed(
      `Obsolete PR cleanup incomplete (${summary.errors.length} error(s)): ${String(summary.errors[0])}`
    )
  }
  return summary
}
