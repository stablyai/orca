import { z } from 'zod'
import type { PullRequestLookup, PullRequestReview, TicketFacts } from '../contracts'
import { cleanReport } from '../dispatcher/stop-report'
import type { Exec } from '../runner/orca/orca-cli'
import { MAX_QUOTED, QUOTED_CHARS, readPullRequestDetails } from './pull-request-preview'

const checkSchema = z.union([
  z.object({
    __typename: z.literal('CheckRun'),
    name: z.string(),
    workflowName: z.string().nullish(),
    status: z.string(),
    conclusion: z.string().nullish(),
    startedAt: z.string().nullish(),
    detailsUrl: z.string().nullish()
  }),
  z.object({
    __typename: z.literal('StatusContext'),
    context: z.string(),
    state: z.string(),
    startedAt: z.string().nullish(),
    targetUrl: z.string().nullish()
  })
])
type Check = z.infer<typeof checkSchema>

const viewed = z.object({
  number: z.number().int().positive(),
  url: z.string(),
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  isDraft: z.boolean(),
  headRefName: z.string(),
  headRefOid: z.string().nullish(),
  mergeable: z.string().nullish(),
  createdAt: z.string(),
  mergedAt: z.string().nullish(),
  author: z.object({ login: z.string() }).nullish(),
  reviews: z.array(
    z.object({
      id: z.string(),
      state: z.string(),
      author: z.object({ login: z.string() }).nullish(),
      commit: z.object({ oid: z.string() }).nullish(),
      body: z.string().nullish(),
      submittedAt: z.string().nullish()
    })
  ),
  statusCheckRollup: z.array(checkSchema).nullish()
})
const VIEW_FIELDS = Object.keys(viewed.shape).join(',')

const runSchema = z.object({
  id: z.number(),
  workflow_id: z.number(),
  head_sha: z.string(),
  status: z.string().nullable(),
  conclusion: z.string().nullable(),
  created_at: z.string(),
  run_attempt: z.number().default(1)
})
const runList = z.object({ total_count: z.number(), workflow_runs: z.array(runSchema) })
export type CiRun = z.infer<typeof runSchema>
type Outcome = Pick<CiRun, 'status' | 'conclusion'>

const RUNS_PER_PAGE = 100
const MAX_RUN_PAGES = 3
const RUN_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+/
const PASSED = new Set(['SUCCESS'])
const NEUTRAL = new Set(['SKIPPED', 'NEUTRAL'])
const UNFINISHED = new Set(['cancelled', 'stale', 'action_required'])

function checkState(check: Check): TicketFacts['ciState'] {
  if (check.__typename === 'StatusContext') {
    return PASSED.has(check.state)
      ? 'passing'
      : check.state === 'FAILURE' || check.state === 'ERROR'
        ? 'failing'
        : 'pending'
  }
  if (check.status !== 'COMPLETED') {
    return 'pending'
  }
  const conclusion = check.conclusion ?? ''
  // Anything unrecognised is failing, so it is never shown as green.
  return PASSED.has(conclusion) ? 'passing' : NEUTRAL.has(conclusion) ? null : 'failing'
}

/** A check started again on the same commit is listed next to its earlier result. */
function latestOfEach(checks: Check[]): Check[] {
  const latest = new Map<string, Check>()
  for (const check of checks) {
    const key =
      check.__typename === 'CheckRun'
        ? JSON.stringify([check.workflowName, check.name])
        : check.context
    const other = latest.get(key)
    if (!other || (check.startedAt ?? '') >= (other.startedAt ?? '')) {
      latest.set(key, check)
    }
  }
  return [...latest.values()]
}

/** The last commit's checks as one result, and the run that decided it. */
function latestCi(all: Check[]): Pick<TicketFacts, 'ciState' | 'ciUrl'> {
  const ciState =
    (['failing', 'pending', 'passing'] as const).find((state) =>
      all.some((check) => checkState(check) === state)
    ) ?? null
  const urls = all
    .filter((check) => ciState && checkState(check) === ciState)
    .map((check) => (check.__typename === 'CheckRun' ? check.detailsUrl : check.targetUrl))
  const ciUrl = urls.map((url) => RUN_URL.exec(url ?? '')?.[0]).find(Boolean) ?? null
  return { ciState, ciUrl }
}

const nameOf = (check: Check): string =>
  check.__typename === 'CheckRun' ? check.name : check.context

type Viewed = z.infer<typeof viewed>

/** A later comment does not take a request for changes back; only an approval or a dismissal does. */
function requestedChanges({ reviews, author }: Viewed): PullRequestReview['changes'] {
  const latest = new Map<string, Viewed['reviews'][number]>()
  for (const review of [...reviews].sort((a, b) =>
    (a.submittedAt ?? '').localeCompare(b.submittedAt ?? '')
  )) {
    const reviewer = review.author?.login
    const decides = review.state !== 'PENDING' && review.state !== 'COMMENTED'
    if (decides && (!reviewer || reviewer !== author?.login)) {
      latest.set(reviewer || review.id, review)
    }
  }
  return [...latest.values()]
    .filter(({ state }) => state === 'CHANGES_REQUESTED')
    .map((review) => ({
      id: review.id,
      author: review.author?.login ?? '',
      body: cleanReport(review.body ?? '', QUOTED_CHARS)
    }))
}

/**
 * Whether the first commit whose workflows all finished passed them, as they first ran. A commit
 * whose run was cancelled, as a newer push does, never finished. Null while that is not known.
 */
export async function firstRunPassed(
  runs: CiRun[],
  attempt: (id: number, number: number) => Promise<Outcome>
): Promise<boolean | null> {
  const commits = new Map<string, Map<number, CiRun[]>>()
  for (const run of [...runs].sort(
    (a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id
  )) {
    const workflows = commits.get(run.head_sha) ?? new Map<number, CiRun[]>()
    workflows.set(run.workflow_id, [...(workflows.get(run.workflow_id) ?? []), run])
    commits.set(run.head_sha, workflows)
  }
  const firstOutcome = async (sameWorkflow: CiRun[]): Promise<Outcome | null> => {
    for (const run of sameWorkflow) {
      for (let number = 1; number <= run.run_attempt; number += 1) {
        // The list shows only the last attempt, which a re-run may have turned green.
        const outcome = number === run.run_attempt ? run : await attempt(run.id, number)
        if (outcome.status !== 'completed' || !UNFINISHED.has(outcome.conclusion ?? '')) {
          return outcome
        }
      }
    }
    return null
  }
  for (const workflows of commits.values()) {
    const outcomes = await Promise.all([...workflows.values()].map(firstOutcome))
    const finished = outcomes.filter((outcome) => outcome?.status === 'completed')
    const conclusions = finished.map((outcome) => (outcome?.conclusion ?? '').toUpperCase())
    if (conclusions.some((value) => !PASSED.has(value) && !NEUTRAL.has(value))) {
      return false
    }
    if (outcomes.some((outcome) => outcome && outcome.status !== 'completed')) {
      return null
    }
    if (finished.length === outcomes.length && conclusions.some((value) => PASSED.has(value))) {
      return true
    }
  }
  return null
}

export function createPullRequestFactsReader(
  exec: Exec,
  slugOf: (repo: string) => Promise<string | null>
): Required<Pick<PullRequestLookup, 'facts' | 'reverts'>> {
  async function gh(args: string[]): Promise<unknown> {
    const result = await exec('gh', args)
    if (result.code !== 0) {
      throw new Error('gh failed')
    }
    return JSON.parse(result.stdout)
  }

  async function readFirstRun(
    slug: string,
    branch: string,
    openedAt: string
  ): Promise<boolean | null> {
    const runs: CiRun[] = []
    for (let page = 1; page <= MAX_RUN_PAGES; page += 1) {
      const query = new URLSearchParams({
        branch,
        event: 'pull_request',
        // Leaves out an earlier pull request of the same branch.
        created: `>=${openedAt}`,
        per_page: String(RUNS_PER_PAGE),
        page: String(page)
      })
      const read = runList.parse(await gh(['api', `repos/${slug}/actions/runs?${query}`]))
      runs.push(...read.workflow_runs)
      if (runs.length >= read.total_count) {
        return firstRunPassed(runs, async (id, number) =>
          runSchema.parse(await gh(['api', `repos/${slug}/actions/runs/${id}/attempts/${number}`]))
        )
      }
    }
    // The newest come first, so the first run is among those not read.
    return null
  }

  return {
    async facts(repo, number, known) {
      try {
        const slug = await slugOf(repo)
        if (!slug) {
          return null
        }
        const view = viewed.parse(
          await gh(['pr', 'view', String(number), '-R', slug, `--json=${VIEW_FIELDS}`])
        )
        const reviewed = view.reviews.filter(
          (review) => review.state !== 'PENDING' && review.author?.login !== view.author?.login
        )
        const checks = latestOfEach(view.statusCheckRollup ?? [])
        const states = checks.map(checkState)
        // A preview is often taken down once the pull request closes.
        const { previewUrl, threads } =
          view.state === 'OPEN'
            ? await readPullRequestDetails(gh, slug, number)
            : { previewUrl: null, threads: null }
        const first =
          known ??
          (await readFirstRun(slug, view.headRefName, view.createdAt).catch((): null => null))
        return {
          branch: view.headRefName,
          prNumber: view.number,
          prUrl: view.url,
          prState:
            view.state === 'MERGED'
              ? 'merged'
              : view.state === 'CLOSED'
                ? 'closed'
                : view.isDraft
                  ? 'draft'
                  : 'open',
          ...latestCi(checks),
          previewUrl,
          head: view.headRefOid ?? null,
          review: {
            checks: checks.length,
            running: states.includes('pending'),
            failed: checks
              .filter((_, index) => states[index] === 'failing')
              .slice(0, MAX_QUOTED)
              .map((check) => cleanReport(nameOf(check), 200)),
            conflicting: view.mergeable === 'CONFLICTING',
            changes: requestedChanges(view),
            threads
          },
          ciFirstPassed: first,
          reviewRounds: new Set(reviewed.map((review) => review.commit?.oid || review.id)).size,
          mergedAt: view.mergedAt || null
        }
      } catch {
        return null
      }
    },
    async reverts(repo) {
      try {
        const slug = await slugOf(repo)
        if (!slug) {
          return null
        }
        const found = z
          .array(z.object({ number: z.number(), title: z.string(), body: z.string() }))
          .parse(
            await gh([
              'pr',
              'list',
              '-R',
              slug,
              '--state=merged',
              '--search=revert in:title',
              '--limit=100',
              '--json=number,title,body'
            ])
          )
        const reverts = new Map<number, number>()
        for (const { number, title, body } of found) {
          // Both are what GitHub's Revert button writes; anything looser would be a guess.
          const [, of, reverted] = /^Reverts ([\w.-]+\/[\w.-]+)#(\d+)\s*$/m.exec(body) ?? []
          if (title.startsWith('Revert "') && of?.toLowerCase() === slug.toLowerCase()) {
            reverts.set(Number(reverted), number)
          }
        }
        return reverts
      } catch {
        return null
      }
    }
  }
}
