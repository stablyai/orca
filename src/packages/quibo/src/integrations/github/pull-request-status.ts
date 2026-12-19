import { runProcess } from '@orca/process-host'
import { z } from 'zod'

const DEFAULT_TIMEOUT_MS = 20_000
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024
const REPOSITORY = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/
const FIELDS = [
  'number',
  'title',
  'url',
  'state',
  'isDraft',
  'headRefName',
  'reviewDecision',
  'mergeable',
  'mergeStateStatus',
  'statusCheckRollup'
].join(',')

const checkSchema = z.union([
  z.looseObject({
    __typename: z.literal('CheckRun'),
    name: z.string(),
    status: z.string(),
    conclusion: z.string().nullish(),
    detailsUrl: z.string().nullish()
  }),
  z.looseObject({
    __typename: z.literal('StatusContext'),
    context: z.string(),
    state: z.string(),
    targetUrl: z.string().nullish()
  })
])

const pullRequestSchema = z.looseObject({
  number: z.number().int(),
  title: z.string(),
  url: z.string(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: z.boolean(),
  headRefName: z.string(),
  reviewDecision: z.string().nullish(),
  mergeable: z.string(),
  mergeStateStatus: z.string(),
  statusCheckRollup: z.array(checkSchema).nullish()
})

export type CheckState = 'passing' | 'failing' | 'pending' | 'skipped'

export type PullRequestCheck = { name: string; state: CheckState; url: string | null }

export type PullRequestStatus = {
  number: number
  title: string
  url: string
  branch: string
  state: 'open' | 'closed' | 'merged'
  draft: boolean
  review: 'approved' | 'changes-requested' | 'review-required' | 'none'
  mergeability: 'mergeable' | 'conflicting' | 'blocked' | 'unknown'
  checks: PullRequestCheck[]
  checkSummary: 'passing' | 'failing' | 'pending' | 'none'
}

export class GitHubStatusError extends Error {
  constructor(
    readonly kind: 'invalid-argument' | 'unavailable' | 'timeout' | 'output' | 'failed',
    message: string
  ) {
    super(message)
    this.name = 'GitHubStatusError'
  }
}

function checkState(check: z.infer<typeof checkSchema>): CheckState {
  if (check.__typename === 'StatusContext') {
    return check.state === 'SUCCESS'
      ? 'passing'
      : check.state === 'FAILURE' || check.state === 'ERROR'
        ? 'failing'
        : 'pending'
  }
  if (check.status !== 'COMPLETED') {
    return 'pending'
  }
  if (check.conclusion === 'SUCCESS') {
    return 'passing'
  }
  // Anything unrecognised counts as failing so it is never shown as green.
  return check.conclusion === 'SKIPPED' || check.conclusion === 'NEUTRAL' ? 'skipped' : 'failing'
}

function summarise(checks: readonly PullRequestCheck[]): PullRequestStatus['checkSummary'] {
  const states = new Set(checks.map((check) => check.state))
  if (states.has('failing')) {
    return 'failing'
  }
  if (states.has('pending')) {
    return 'pending'
  }
  return states.has('passing') ? 'passing' : 'none'
}

const REVIEWS: Record<string, PullRequestStatus['review']> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes-requested',
  REVIEW_REQUIRED: 'review-required'
}

/** Parses `gh pr view --json` output. */
export function parsePullRequestStatus(stdout: string): PullRequestStatus {
  let json: unknown
  try {
    json = JSON.parse(stdout)
  } catch {
    throw new GitHubStatusError('output', 'gh did not print JSON')
  }
  const parsed = pullRequestSchema.safeParse(json)
  if (!parsed.success) {
    throw new GitHubStatusError('output', `gh pr view: ${z.prettifyError(parsed.error)}`)
  }
  const data = parsed.data
  const checks = (data.statusCheckRollup ?? []).map((check) => ({
    name: check.__typename === 'CheckRun' ? check.name : check.context,
    state: checkState(check),
    url: (check.__typename === 'CheckRun' ? check.detailsUrl : check.targetUrl) ?? null
  }))
  return {
    number: data.number,
    title: data.title,
    url: data.url,
    branch: data.headRefName,
    state: data.state === 'OPEN' ? 'open' : data.state === 'MERGED' ? 'merged' : 'closed',
    draft: data.isDraft,
    review: REVIEWS[data.reviewDecision ?? ''] ?? 'none',
    mergeability:
      data.mergeable === 'CONFLICTING'
        ? 'conflicting'
        : data.mergeStateStatus === 'BLOCKED' || data.mergeStateStatus === 'BEHIND'
          ? 'blocked'
          : data.mergeable === 'MERGEABLE'
            ? 'mergeable'
            : 'unknown',
    checks,
    checkSummary: summarise(checks)
  }
}

export type GitHubStatusOptions = {
  /** Overrides the `gh` login, e.g. with a GitHub App installation token. */
  token?: string
  program?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
}

export type GitHubStatus = {
  /** `pullRequest` is a PR number or a branch name. */
  pullRequest: (repository: string, pullRequest: number | string) => Promise<PullRequestStatus>
}

export function createGitHubStatus(options: GitHubStatusOptions = {}): GitHubStatus {
  return {
    pullRequest: async (repository, pullRequest) => {
      const ref = String(pullRequest)
      // Why: a value starting with `-` would be read by gh as a flag.
      if (!REPOSITORY.test(repository) || ref === '' || ref.startsWith('-')) {
        throw new GitHubStatusError('invalid-argument', 'not a repository and pull request')
      }
      const result = await runProcess({
        program: options.program ?? 'gh',
        args: ['pr', 'view', ref, '--repo', repository, '--json', FIELDS],
        env: {
          ...(options.env ?? process.env),
          GH_PROMPT_DISABLED: '1',
          ...(options.token ? { GH_TOKEN: options.token } : {})
        },
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxOutputBytes: MAX_OUTPUT_BYTES,
        killOnOutputLimit: true
      }).catch(() => {
        throw new GitHubStatusError('unavailable', 'Cannot run the GitHub CLI (gh)')
      })
      if (result.timedOut) {
        throw new GitHubStatusError('timeout', 'gh pr view timed out')
      }
      if (result.outputTruncated) {
        throw new GitHubStatusError('output', 'gh printed more than the output limit')
      }
      if (result.code !== 0) {
        throw new GitHubStatusError('failed', result.stderr.trim() || `gh exited ${result.code}`)
      }
      return parsePullRequestStatus(result.stdout)
    }
  }
}
