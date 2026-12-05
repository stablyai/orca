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

const TARGET_PATHS = new Set(TARGETS.map(([workflow]) => `.github/workflows/${workflow}`))

// GITHUB_TOKEN gets ~1,000 requests/hour per repo; anything over these is left for the next sweep.
export const DEFAULT_LIMITS = Object.freeze({
  maxPrLookups: 100,
  maxCacheDeletions: 100,
  maxRunCancellations: 50
})

const ACTIVE_RUN_STATUSES = ['queued', 'in_progress', 'pending', 'waiting']
const SHA = /^[0-9a-f]{40}$/
const PR_CACHE_REF = /^refs\/pull\/(\d+)\/merge$/
const CONCURRENCY_API_VERSION = '2026-03-10'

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

// Open PRs list their runs; closed and fork PRs' runs carry an empty array and are left unmapped.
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

// prNumber selects the fast path for one PR (closed: its caches too; findRuns: its group runs).
export async function cleanObsoletePrWork({ github, core, owner, repo, ...options }) {
  const { prNumber = null, closed = false, findRuns = true, dryRun = false } = options
  const limits = options.limits ?? DEFAULT_LIMITS
  const summary = { cancelled: [], deleted: [], deferred: 0, lookups: 0, errors: [], dryRun }
  let halted = false
  // One API call; ignored statuses, failures and calls after a halt all yield null, so callers skip.
  const call = async (detail, request, ignore = [404]) => {
    if (halted) {
      return null
    }
    try {
      return await request()
    } catch (error) {
      if (!ignore.includes(error?.status)) {
        summary.errors.push(`${detail} failed (${error?.status ?? 'request error'})`)
        core.error(summary.errors.at(-1))
        // Rate limits and missing permissions apply to every later call, so stop rather than hammer.
        halted ||= error?.status === 403 || error?.status === 429
      }
      return null
    }
  }
  const mutate = async (done, cap, id, what, request, ignore) => {
    if (done.length >= cap) {
      summary.deferred += 1
    } else if (!halted) {
      core.info(`${dryRun ? 'Would ' : ''}${what}`)
      if (dryRun || (await call(what, request, ignore))) {
        done.push(id)
      }
    }
  }
  const work = new Map()
  const entryFor = (number) => {
    if (!work.has(number)) {
      work.set(number, { caches: new Map(), runs: new Map() })
    }
    return work.get(number)
  }

  // Phase 1: read-only discovery, grouped by PR number so each PR is looked up once.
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
        const number =
          run?.event === 'pull_request' && TARGET_PATHS.has(run.path) && sweepRunPrNumber(run)
        if (number && isPositiveInt(run.id)) {
          entryFor(number).runs.set(run.id, run)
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
      const members = response?.data?.group_name === name ? response.data.group_members : []
      // Job-level members belong to release/manual jobs, never to whole PR runs.
      for (const member of Array.isArray(members) ? members : []) {
        const id = member?.run_id
        if (member?.job_id === undefined && isPositiveInt(id) && !runs.has(id)) {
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

  // Phase 2: one fresh lookup per PR, oldest first, then only the mutations that lookup proves safe.
  const numbers = [...work.keys()]
    .filter((number) => work.get(number).caches.size > 0 || work.get(number).runs.size > 0)
    .sort((a, b) => a - b)
  for (const [index, number] of numbers.entries()) {
    const capsFull =
      summary.cancelled.length >= limits.maxRunCancellations &&
      summary.deleted.length >= limits.maxCacheDeletions
    if (halted || capsFull || summary.lookups >= limits.maxPrLookups) {
      summary.deferred += halted ? 0 : numbers.length - index
      break
    }
    summary.lookups += 1
    // A 404 or any failed lookup is never treated as closed.
    const response = await call(`PR #${number} lookup`, () =>
      github.rest.pulls.get({ owner, repo, pull_number: number })
    )
    const pr = response?.status === 200 ? response.data : null
    if (pr?.number !== number || (pr.state !== 'open' && pr.state !== 'closed')) {
      core.info(`PR #${number} could not be verified; skipping`)
      continue
    }
    const { caches, runs } = work.get(number)
    for (const run of runs.values()) {
      const reason = runDisposition(run, pr)
      if (reason) {
        // 409: the run already finished.
        await mutate(
          summary.cancelled,
          limits.maxRunCancellations,
          run.id,
          `cancel ${reason} PR #${number} run ${run.id} (${run.path})`,
          () => github.rest.actions.cancelWorkflowRun({ owner, repo, run_id: run.id }),
          [404, 409]
        )
      }
    }
    for (const cache of pr.state === 'closed' ? caches.values() : []) {
      await mutate(
        summary.deleted,
        limits.maxCacheDeletions,
        cache.id,
        `delete closed PR #${number} cache ${cache.id} (${cache.size_in_bytes ?? 0} B)`,
        () => github.rest.actions.deleteActionsCacheById({ owner, repo, cache_id: cache.id })
      )
    }
  }

  core.info(
    `${dryRun ? 'Dry run: ' : ''}${summary.cancelled.length} run(s) cancelled, ` +
      `${summary.deleted.length} cache(s) deleted, ${summary.lookups} PR lookup(s)`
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
      `Obsolete PR cleanup incomplete (${summary.errors.length} error(s)): ${summary.errors[0]}`
    )
  }
  return summary
}
