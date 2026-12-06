// Cancels pull_request runs that a newer push or an unmerged close made obsolete, and deletes caches
// scoped to closed PRs' merge refs. Fail-closed: every mutation needs a fresh pulls.get proving the PR
// is closed (or moved to a newer head), every cancellation also a fresh getWorkflowRun, and repositories
// are matched by immutable numeric id; lookup errors, 404s and unmappable runs are skipped.

// Workflows whose PR runs may be cancelled, keyed by the concurrency group each derives from the PR number.
// Event-time cancellation relies on each workflow here defining its PR-scoped group 1:1 with its own
// file (the workflow wiring test checks this against .github/workflows). The group only nominates runs:
// each is kept unless its path is that workflow, its repository, head repository and branch match the PR
// by numeric id and name, it falls inside the PR's lifetime, and fresh getWorkflowRun and pulls.get
// responses still qualify it right before the cancel.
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
// rest waits for the next sweep. pulls.get/pulls.list lookups split into owner:branch ownership checks
// for sweep runs (maxHeadResolves), one fresh lookup per cancellation (maxRunCancellations), and the
// remaining window of PRs a sweep checks; open-PR hint pages are only fetched when candidates exceed it.
// Decision-time getWorkflowRun re-checks have their own cap (maxRunLookups), and resolving the repository
// id costs at most one repos.get per run, only when the event payload lacks it.
export const DEFAULT_LIMITS = Object.freeze({
  maxPrLookups: 160,
  maxHeadResolves: 30,
  maxRunCancellations: 30,
  maxRunLookups: 30,
  maxCacheDeletions: 100,
  maxOpenPrPages: 15,
  maxRunPages: 10
})

const ACTIVE_RUN_STATUSES = ['queued', 'in_progress', 'pending', 'waiting', 'requested']
const SHA = /^[0-9a-f]{40}$/
const PR_CACHE_REF = /^refs\/pull\/(\d+)\/merge$/
const CONCURRENCY_API_VERSION = '2026-03-10'
const HOUR_MS = 3_600_000
const HEAD_PAGE = 10
const RUN_PAGE = 100

const isPositiveInt = (value) => Number.isSafeInteger(value) && value > 0
const timeOf = (value) => (typeof value === 'string' ? Date.parse(value) : Number.NaN)
// Same immutable repository: both ids present and equal (names change on renames and transfers).
const sameId = (a, b) => isPositiveInt(a) && a === b
// Chunks a rotation splits a list into; with no budget nothing is picked, so there is nothing to rotate.
const chunkCount = (length, size) => (size > 0 ? Math.max(1, Math.ceil(length / size)) : 1)

export function prNumberFromCacheRef(ref) {
  const match = typeof ref === 'string' ? PR_CACHE_REF.exec(ref) : null
  const number = match ? Number(match[1]) : Number.NaN
  return isPositiveInt(number) ? number : null
}

// 'superseded' | 'closed' | null for a run of the given target workflow, judged against a freshly
// fetched PR of the repository with numeric id repoId and name fullName; anything missing, mismatched
// or unexpected is null (keep the run). sameRepo (the event fast path) also requires the head repository
// to be this one.
// Rerun policy: on an open PR a run is obsolete once the head moved past its SHA, reruns included. On a
// closed, unmerged PR a run is obsolete only if its current attempt was created and started no later
// than the close; GitHub sets run_started_at on every queued and running attempt and resets it on a
// rerun, so a missing or unparseable start (or attempt number) keeps the run, as does a deliberate rerun
// after the close. Merged PRs keep every run, and a run created before the PR opened belongs to some
// other PR.
export function runDisposition(run, pr, { repoId, fullName, path, sameRepo = false } = {}) {
  const prCreated = timeOf(pr?.created_at)
  const runCreated = timeOf(run?.created_at)
  const headId = run?.head_repository?.id
  if (
    run?.event !== 'pull_request' ||
    !TARGET_PATHS.has(path) ||
    run.path !== path ||
    !ACTIVE_RUN_STATUSES.includes(run.status) ||
    !SHA.test(run.head_sha ?? '') ||
    !sameId(run.repository?.id, repoId) ||
    !sameId(pr?.base?.repo?.id, repoId) ||
    !sameId(headId, pr.head?.repo?.id) ||
    (sameRepo && headId !== repoId) ||
    run.repository.full_name !== fullName ||
    pr.base.repo.full_name !== fullName ||
    typeof pr.head.repo.full_name !== 'string' ||
    run.head_repository.full_name !== pr.head.repo.full_name ||
    run.head_branch !== pr.head.ref ||
    !Number.isFinite(prCreated) ||
    !Number.isFinite(runCreated) ||
    runCreated < prCreated
  ) {
    return null
  }
  if (pr.state === 'open') {
    return SHA.test(pr.head.sha ?? '') && run.head_sha !== pr.head.sha ? 'superseded' : null
  }
  const closedAt = timeOf(pr.closed_at)
  const startedAt = timeOf(run.run_started_at)
  return pr.state === 'closed' &&
    pr.merged_at === null &&
    isPositiveInt(run.run_attempt) &&
    Number.isFinite(closedAt) &&
    runCreated <= closedAt &&
    Number.isFinite(startedAt) &&
    startedAt <= closedAt
    ? 'closed'
    : null
}

// The PR GitHub links to a sweep run: 0 when none is linked (closed and fork PRs), null when the link is
// ambiguous or does not carry this base repository's id and the run's head repository id, so the run
// is left alone.
function linkedPrNumber(run, repoId) {
  if (!Array.isArray(run.pull_requests)) {
    return null
  }
  if (run.pull_requests.length === 0) {
    return 0
  }
  const [entry] = run.pull_requests
  return run.pull_requests.length === 1 &&
    isPositiveInt(entry?.number) &&
    sameId(entry.base?.repo?.id, repoId) &&
    sameId(entry.head?.repo?.id, run.head_repository?.id)
    ? entry.number
    : null
}

// owner:branch for pulls.list({ head }); null when the head repo is gone or the run lacks a branch.
function headLabel(run) {
  const login = run.head_repository?.owner?.login
  const fullName = run.head_repository?.full_name
  const branch = run.head_branch
  return isPositiveInt(run.head_repository?.id) &&
    typeof login === 'string' &&
    typeof fullName === 'string' &&
    fullName.startsWith(`${login}/`) &&
    typeof branch === 'string' &&
    branch !== ''
    ? `${login}:${branch}`
    : null
}

// Splits a sorted list into ceil(length / window) chunks and puts chunk (digit mod count) first, so while
// the list is unchanged every entry leads a sweep within that many consecutive digits. Entries only
// leave the list once a sweep cleaned them up, which is itself progress.
export function rotateWindow(list, window, digit) {
  const chunks = Math.ceil(list.length / window)
  if (chunks <= 1) {
    return list
  }
  const start = (digit % chunks) * window
  return [...list.slice(start), ...list.slice(0, start)]
}

// Starts a list at index (digit mod length), keeping the circular order.
const rotateStart = (list, digit) => {
  const start = list.length > 0 ? digit % list.length : 0
  return [...list.slice(start), ...list.slice(0, start)]
}

// The share of a window each priority group gets: a non-empty group never gets zero slots while the
// window has room (a one-slot window alternates by digit), and slots one group cannot use spill over.
export function splitWindow(window, firstCount, restCount, digit) {
  let share = window > 1 ? Math.max(1, Math.floor(window / 4)) : digit % 2
  if (firstCount === 0) {
    share = window
  } else if (restCount === 0) {
    share = 0
  }
  const firstBudget = Math.min(firstCount, window - Math.min(restCount, share))
  return [firstBudget, Math.min(restCount, window - firstBudget)]
}

const wellFormedMember = (member) =>
  member !== null &&
  typeof member === 'object' &&
  (member.job_id !== undefined || isPositiveInt(member.run_id))

// prNumber selects the fast path for one PR (closed: its caches too; findRuns: its group runs). repoId is
// this repository's numeric id when the caller already knows it; otherwise one repos.get resolves it.
//
// Rotation: the hourly slot is read as a mixed-radix odometer, one digit per stage, so the stages never
// move in lockstep: digit 1 picks the owner:branch chunk to resolve (radix H), digit 2 the one-slot
// window alternation (radix 1 or 2), digit 3 the PR-window chunk of each priority group (radix W, the
// larger group's chunk count), digit 4 the PR the batch starts at (radix L, the batch length) and the
// rest the cache and run each PR starts at. Every radix is fixed by the lists and the lower digits, so
// while the lists are unchanged every combination of chunks, batch start and item start is reached
// within H * 2 * W * L * max(caches, runs) consecutive sweeps; lists only shrink through progress.
export async function cleanObsoletePrWork({ github, core, owner, repo, ...options }) {
  const { prNumber = null, closed = false, findRuns = true, dryRun = false } = options
  const limits = { ...DEFAULT_LIMITS, ...options.limits }
  const fullName = `${owner}/${repo}`
  let digit = Math.floor((options.now ?? Date.now()) / HOUR_MS)
  const summary = { cancelled: [], deleted: [], deferred: 0, errors: [], warnings: [], dryRun }
  Object.assign(summary, { lookups: 0, runLookups: 0, repoLookups: 0 })
  Object.assign(summary, { cancelAttempts: 0, deleteAttempts: 0, openHintPages: 0 })
  let halted = false
  const report = (message) => {
    summary.errors.push(message)
    core.error(message)
  }
  const warn = (message) => {
    summary.warnings.push(message)
    core.warning(message)
  }
  const finish = () => {
    if (summary.deferred > 0) {
      warn(`${summary.deferred} item(s) exceeded this run's caps; left for the next sweep`)
    }
    core.info(
      `${dryRun ? 'Dry run: ' : ''}${summary.cancelled.length} run(s) cancelled, ` +
        `${summary.deleted.length} cache(s) deleted, ${summary.lookups} PR lookup(s), ` +
        `${summary.runLookups} run re-check(s), ${summary.openHintPages} open-PR hint page(s), ` +
        `${summary.warnings.length} warning(s)`
    )
    return summary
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

  // Every check compares immutable numeric repository ids; without a verified id nothing is touched.
  let repoId = options.repoId
  if (!isPositiveInt(repoId)) {
    summary.repoLookups += 1
    const response = await call('Repository lookup', () => github.rest.repos.get({ owner, repo }))
    const data = response?.status === 200 ? response.data : null
    repoId = isPositiveInt(data?.id) && data.full_name === fullName ? data.id : null
    if (repoId === null) {
      report(`Repository id of ${fullName} could not be verified; nothing was cancelled or deleted`)
      return finish()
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
    return pr?.number === number &&
      (pr.state === 'open' || pr.state === 'closed') &&
      sameId(pr.base?.repo?.id, repoId)
      ? pr
      : null
  }
  // Every attempted mutation counts against its cap, whatever the API answers. Returns true when the
  // call failed with an unexpected status, so the caller can stop working on that PR.
  const mutate = async (done, attempts, cap, id, what, request, ignore) => {
    if (summary[attempts] >= cap) {
      summary.deferred += 1
      return false
    }
    if (halted) {
      return false
    }
    summary[attempts] += 1
    core.info(`${dryRun ? 'Would ' : ''}${what}`)
    const errorsBefore = summary.errors.length
    if (dryRun || (await call(what, request, ignore))) {
      done.push(id)
    }
    return summary.errors.length > errorsBefore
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
    const byLabel = new Map()
    for (const status of ACTIVE_RUN_STATUSES) {
      let pages = 0
      let total = 0
      const runs = await call(`Listing ${status} runs`, () =>
        github.paginate(
          github.rest.actions.listWorkflowRunsForRepo,
          { owner, repo, event: 'pull_request', status, per_page: RUN_PAGE },
          (response, done) => {
            pages += 1
            total = Math.max(total, Number(response.data?.total_count) || 0)
            if (pages >= limits.maxRunPages) {
              done()
            }
            return response.data
          }
        )
      )
      // Filtered run searches stop at 1,000 results, so runs past that are not seen this sweep.
      if (runs && (total > runs.length || runs.length >= limits.maxRunPages * RUN_PAGE)) {
        warn(`Listing ${status} runs stopped at ${runs.length} of ${total} matching runs`)
      }
      for (const run of runs ?? []) {
        if (
          run?.event !== 'pull_request' ||
          !TARGET_PATHS.has(run.path) ||
          !isPositiveInt(run.id) ||
          !sameId(run.repository?.id, repoId)
        ) {
          continue
        }
        const linked = linkedPrNumber(run, repoId)
        const label = headLabel(run)
        if (linked !== null && label) {
          byLabel.set(label, [...(byLabel.get(label) ?? []), { run, linked }])
        }
      }
    }
    // Ownership: owner:branch must have exactly one PR into this repo, ever. A reused branch name is
    // ambiguous even when GitHub links the run to one PR, so its runs are left alone.
    const sortedLabels = [...byLabel.keys()].sort()
    const headChunks = chunkCount(sortedLabels.length, limits.maxHeadResolves)
    const labels = rotateWindow(sortedLabels, limits.maxHeadResolves, digit % headChunks)
    digit = Math.floor(digit / headChunks)
    for (const [index, label] of labels.entries()) {
      if (index >= limits.maxHeadResolves) {
        summary.deferred += labels.length - index
        break
      }
      const runs = byLabel.get(label)
      const { run: first } = runs[0]
      const response = await lookup(`Head lookup for run ${first.id}`, () =>
        github.rest.pulls.list({ owner, repo, state: 'all', head: label, per_page: HEAD_PAGE })
      )
      const listed = Array.isArray(response?.data) ? response.data : []
      const [pr] = listed
      const owned =
        listed.length === 1 &&
        isPositiveInt(pr?.number) &&
        sameId(pr.base?.repo?.id, repoId) &&
        sameId(pr.head?.repo?.id, first.head_repository.id) &&
        pr.base.repo.full_name === fullName &&
        pr.head.repo.full_name === first.head_repository.full_name &&
        pr.head.ref === first.head_branch
      for (const { run, linked } of owned ? runs : []) {
        if (linked === 0 || linked === pr.number) {
          entryFor(pr.number).runs.set(run.id, { run, path: run.path })
        }
      }
    }
  } else if (findRuns) {
    // Concurrency groups name the PR number, and each group belongs to exactly one target workflow.
    const { runs } = entryFor(prNumber)
    for (const [workflow, group] of TARGETS) {
      const name = group(prNumber)
      const path = `.github/workflows/${String(workflow)}`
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
          if (run?.data?.id === id && run.data.path === path) {
            runs.set(id, { run: run.data, path })
          } else if (run?.data?.id === id) {
            core.info(`Run ${id} in ${name} is not a ${String(workflow)} run; skipped`)
          }
        }
      }
    }
  }

  // Phase 2: choose this sweep's PRs. When candidates exceed the window, the open-PR list puts likely
  // closed PRs first, but open PRs with runs keep a share so neither group starves the other.
  const window = Math.max(
    1,
    limits.maxPrLookups - limits.maxHeadResolves - limits.maxRunCancellations
  )
  const candidates = [...work.keys()]
    .filter((number) => work.get(number).caches.size > 0 || work.get(number).runs.size > 0)
    .sort((a, b) => a - b)
  let batch = candidates
  if (prNumber === null && candidates.length > window) {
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
    const first = candidates.filter((number) => !open.has(number))
    const rest = candidates.filter((number) => open.has(number) && work.get(number).runs.size > 0)
    const [firstBudget, restBudget] = splitWindow(window, first.length, rest.length, digit)
    digit = window === 1 && first.length > 0 && rest.length > 0 ? Math.floor(digit / 2) : digit
    const windowChunks = Math.max(
      chunkCount(first.length, firstBudget),
      chunkCount(rest.length, restBudget)
    )
    const pick = (list, budget) =>
      budget > 0 ? rotateWindow(list, budget, digit % windowChunks).slice(0, budget) : []
    batch = [...pick(first, firstBudget), ...pick(rest, restBudget)]
    digit = Math.floor(digit / windowChunks)
    summary.deferred += first.length - firstBudget + rest.length - restBudget
  }
  // Start each sweep at a different PR, and each PR at a different cache and run, so an item that keeps
  // failing cannot always go first.
  batch = rotateStart(batch, digit)
  digit = batch.length > 0 ? Math.floor(digit / batch.length) : digit
  const identity = { repoId, fullName, sameRepo: prNumber !== null }

  for (const [index, number] of batch.entries()) {
    const capsFull =
      summary.cancelAttempts >= limits.maxRunCancellations &&
      summary.deleteAttempts >= limits.maxCacheDeletions
    if (halted || capsFull) {
      summary.deferred += halted ? 0 : batch.length - index
      break
    }
    // A 404 or any failed lookup is never treated as closed.
    const pr = await fetchPr(number)
    if (!pr) {
      core.info(`PR #${number} could not be verified; skipping`)
      continue
    }
    const { caches, runs } = work.get(number)
    for (const cache of pr.state === 'closed' ? rotateStart([...caches.values()], digit) : []) {
      const failed = await mutate(
        summary.deleted,
        'deleteAttempts',
        limits.maxCacheDeletions,
        cache.id,
        `delete closed PR #${number} cache ${cache.id} (${cache.size_in_bytes ?? 0} B)`,
        () => github.rest.actions.deleteActionsCacheById({ owner, repo, cache_id: cache.id })
      )
      // A failing PR spends at most one deletion attempt per sweep, leaving the rest to other PRs.
      if (failed) {
        break
      }
    }
    for (const { run, path } of rotateStart([...runs.values()], digit)) {
      if (!runDisposition(run, pr, { ...identity, path })) {
        continue
      }
      if (
        summary.cancelAttempts >= limits.maxRunCancellations ||
        summary.runLookups >= limits.maxRunLookups
      ) {
        summary.deferred += 1
        continue
      }
      // Decision-time freshness: a rerun, reopen or push during this batch must not cancel a current
      // run, so both records are fetched again and must still qualify.
      summary.runLookups += 1
      const response = await call(`Run ${run.id} re-check`, () =>
        github.rest.actions.getWorkflowRun({ owner, repo, run_id: run.id })
      )
      const freshRun =
        response?.status === 200 && response.data?.id === run.id ? response.data : null
      const freshPr = freshRun && (await fetchPr(number))
      const reason = freshPr && runDisposition(freshRun, freshPr, { ...identity, path })
      if (!reason) {
        core.info(`PR #${number} or its run ${run.id} changed or could not be re-checked; skipping`)
        continue
      }
      // 409: the run already finished.
      const failed = await mutate(
        summary.cancelled,
        'cancelAttempts',
        limits.maxRunCancellations,
        run.id,
        `cancel ${reason} PR #${number} run ${run.id} (${run.path})`,
        () => github.rest.actions.cancelWorkflowRun({ owner, repo, run_id: run.id }),
        [404, 409]
      )
      // A run that keeps failing to cancel costs one attempt per sweep; rotation reaches the others.
      if (failed) {
        break
      }
    }
  }

  return finish()
}

// Entry point for actions/github-script. Only the PR number and this repository's id are read from the
// event payload; an id that is missing or names another repository is resolved through repos.get.
export async function main({ github, context, core, env = process.env }) {
  const { owner, repo } = context.repo
  const dryRun = context.eventName === 'workflow_dispatch' && env.DRY_RUN === 'true'
  const repository = context.payload?.repository
  const repoId =
    isPositiveInt(repository?.id) && repository.full_name === `${owner}/${repo}`
      ? repository.id
      : null
  const options = { github, core, owner, repo, dryRun, repoId }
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
