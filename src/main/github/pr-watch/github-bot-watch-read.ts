import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type {
  GitHubPRWatch,
  GitHubPRWatchSnapshot
} from '../../../shared/automation-github-pr-watch'
import { normalizePRCheckHeadSha } from '../../../shared/github/checks/pr-check-head'
import { classifyPRCheckRollupResult } from '../../../shared/source-control/checks/pr-check-status'
import {
  ghExecFileAsync,
  type GhExecOptions
} from '../../git/command-runner/hosted-cli/gh-exec-file'
import { readViewerLogin } from '../client/fetch/authenticated-viewer'
import { readGraphQLPRCheckPages, prCheckRollupRows } from '../client/check/pr-check-rollup'
import { readHeadWorkflowRuns } from '../client/check/rest-pr-check-pages'
import { latestActionsRuns, withoutActionSuites } from '../client/check/pr-check-superseded-runs'
import { acquire, release } from '../execution/github-operation-slots'

const MAX_CHECK_PAGES = 3
const HOST = 'github.com'
type WatchReadOptions = GhExecOptions & { encoding?: BufferEncoding }

type WatchTarget = Pick<GitHubPRWatch, 'account' | 'environmentAuth' | 'subject' | 'armedAt'> &
  Partial<Pick<GitHubPRWatch, 'repositoryId' | 'pullRequestId'>>
type DiscussionKind = 'review' | 'comment' | 'review_comment'
type Discussion = { key: string; kind: DiscussionKind; actor: string; at: number }

export type WatchObservation = {
  repositoryId: string
  pullRequestId: string
  snapshot: GitHubPRWatchSnapshot
  discussion: readonly Discussion[]
  conclusion: string | null
  problem?: string
}

const discussionSchema = lazyZodSchema(() =>
  z.object({
    databaseId: z.number().nullable(),
    author: z.object({ login: z.string() }).nullable(),
    at: z.string().nullable()
  })
)
const pullSchema = lazyZodSchema(() =>
  z.object({
    data: z.object({
      repository: z.object({
        id: z.string(),
        isPrivate: z.boolean(),
        pullRequest: z.object({
          id: z.string(),
          state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
          mergeable: z.enum(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']),
          headRefOid: z.string(),
          comments: z.object({ nodes: z.array(discussionSchema) }),
          reviews: z.object({ nodes: z.array(discussionSchema) })
        })
      })
    })
  })
)
const inlineSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      id: z.number(),
      created_at: z.string(),
      user: z.object({ login: z.string() }).nullable()
    })
  )
)

const pullQuery = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    id isPrivate
    pullRequest(number: $number) {
      id state mergeable headRefOid
      comments(last: 100) { nodes { databaseId author { login } at: createdAt } }
      reviews(last: 100) { nodes { databaseId author { login } at: submittedAt } }
    }
  }
}`

function watchOptions(account?: string, signal?: AbortSignal): WatchReadOptions {
  return {
    host: HOST,
    ...(account ? { ghAccount: { host: HOST, user: account } } : {}),
    signal,
    timeout: 15_000
  }
}

async function readJSON(args: string[], options: GhExecOptions): Promise<unknown> {
  await acquire()
  try {
    const { stdout } = await ghExecFileAsync(['api', ...args], options)
    return JSON.parse(stdout)
  } finally {
    release()
  }
}

export async function armGitHubPRWatch(subject: string): Promise<GitHubPRWatch> {
  const signal = AbortSignal.timeout(30_000)
  const environmentAuth = Boolean(process.env.GH_TOKEN || process.env.GITHUB_TOKEN)
  const account = await readViewerLogin(watchOptions(undefined, signal))
  if (
    !account ||
    (!environmentAuth && (await readViewerLogin(watchOptions(account, signal))) !== account)
  ) {
    throw new Error('To watch this PR, sign in to github.com with gh on the host running the bot.')
  }
  const target: WatchTarget = {
    subject,
    account,
    armedAt: Date.now(),
    ...(environmentAuth ? { environmentAuth: true } : {})
  }
  const { repositoryId, pullRequestId, snapshot, problem } = await observeGitHubPRWatch(
    target,
    signal
  )
  return {
    ...target,
    repositoryId,
    pullRequestId,
    baseline: snapshot,
    ...(problem ? { problem } : {})
  }
}

export async function rearmGitHubPRWatch(watch: GitHubPRWatch): Promise<GitHubPRWatch> {
  const { problem: _previous, ...target } = { ...watch, armedAt: Date.now() }
  const { snapshot, problem } = await observeGitHubPRWatch(target, AbortSignal.timeout(30_000))
  return { ...target, baseline: snapshot, ...(problem ? { problem } : {}) }
}

function discussionItem(
  { databaseId, author, at }: z.infer<typeof discussionSchema>,
  kind: DiscussionKind,
  since: number
): Discussion[] {
  const time = at ? Date.parse(at) : Number.NaN
  if (databaseId === null || !author || !(time >= since)) {
    return []
  }
  return [{ kind, key: `${kind}:${databaseId}`, actor: author.login, at: time }]
}

export async function observeGitHubPRWatch(
  target: WatchTarget,
  signal?: AbortSignal
): Promise<WatchObservation> {
  const [owner, repo, number] = target.subject.split(/[/#]/)
  const repository = { owner, repo, host: HOST }
  const options = watchOptions(target.environmentAuth ? undefined : target.account, signal)
  if (target.environmentAuth) {
    const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
    if (!token) {
      throw new Error('The saved GitHub CLI environment credential is no longer set on this host.')
    }
    options.env = { ...process.env, GH_TOKEN: token }
    if ((await readViewerLogin(options)) !== target.account) {
      throw new Error('The GitHub CLI environment now belongs to another account.')
    }
  }
  const { data } = pullSchema.parse(
    await readJSON(
      [
        'graphql',
        '-f',
        `query=${pullQuery}`,
        '-f',
        `owner=${owner}`,
        '-f',
        `repo=${repo}`,
        '-F',
        `number=${number}`
      ],
      options
    )
  )
  const { id: repositoryId, pullRequest: pull } = data.repository
  if (
    data.repository.isPrivate ||
    (target.repositoryId && target.repositoryId !== repositoryId) ||
    (target.pullRequestId && target.pullRequestId !== pull.id)
  ) {
    throw new Error('The saved public GitHub pull request is no longer available at this address.')
  }
  const head = normalizePRCheckHeadSha(pull.headRefOid)
  if (!head) {
    throw new Error('GitHub did not return a valid pull request head.')
  }
  const since = Math.floor(target.armedAt / 1000) * 1000
  const querySince = new Date(since - 1000).toISOString()
  const inline = inlineSchema.parse(
    await readJSON(
      [
        `repos/${owner}/${repo}/pulls/${number}/comments?since=${querySince}&sort=created&direction=desc&per_page=100`
      ],
      options
    )
  )
  const discussion = [
    ...pull.reviews.nodes.flatMap((row) => discussionItem(row, 'review', since)),
    ...pull.comments.nodes.flatMap((row) => discussionItem(row, 'comment', since)),
    ...inline.flatMap((row) =>
      discussionItem(
        {
          databaseId: row.id,
          author: row.user,
          at: row.created_at
        },
        'review_comment',
        since
      )
    )
  ].filter(({ actor }) => actor.toLowerCase() !== target.account.toLowerCase())
  const { fingerprint, conclusion, problem } =
    pull.state === 'OPEN'
      ? await readCI(repository, Number(number), head, options).catch(() => ({
          fingerprint: '',
          conclusion: null,
          problem:
            'CI read incomplete; reviews, comments and PR state are still checked. Check Actions access and API limits on the bot host.'
        }))
      : { fingerprint: '', conclusion: null, problem: undefined }
  return {
    repositoryId,
    pullRequestId: pull.id,
    discussion,
    conclusion,
    ...(problem ? { problem } : {}),
    snapshot: {
      head,
      state: pull.state,
      conflict: pull.mergeable === 'UNKNOWN' ? null : pull.mergeable === 'CONFLICTING',
      ci: fingerprint,
      recent: discussion.map(({ key }) => key).sort()
    }
  }
}

async function readCI(
  repository: { owner: string; repo: string; host: string },
  number: number,
  head: string,
  options: WatchReadOptions
): Promise<{ fingerprint: string; conclusion: string | null; problem?: string }> {
  await acquire()
  try {
    return await readHeadCI(repository, number, head, options)
  } finally {
    release()
  }
}

async function readHeadCI(
  repository: { owner: string; repo: string; host: string },
  number: number,
  head: string,
  options: WatchReadOptions
): Promise<{ fingerprint: string; conclusion: string | null }> {
  // A workflow can wait for approval before it appears in the PR's check contexts.
  const { runs, supersededSuites } = latestActionsRuns(
    (await readHeadWorkflowRuns(repository, head, options, true, MAX_CHECK_PAGES)).filter(
      (run) => run.event === 'pull_request' || run.event === 'push'
    )
  )
  // Confirm the PR is still on this head after reading its Actions runs.
  const observed = await readGraphQLPRCheckPages(repository, number, options, {
    detailed: true,
    headSha: head,
    pageLimit: MAX_CHECK_PAGES
  })
  const pages = withoutActionSuites(observed, supersededSuites)
  const rows = prCheckRollupRows(pages)
  const rollup = classifyPRCheckRollupResult([...rows, ...runs], true)
  const representedSuites = new Set(
    pages.contexts.flatMap((row) =>
      row.__typename === 'CheckRun' ? [row.checkSuite.databaseId] : []
    )
  )
  const actionRequired = runs.filter((run) => run.conclusion === 'action_required')
  const approval =
    rows.some((row) => typeof row === 'object' && row !== null && 'pendingApproval' in row) ||
    actionRequired.some(
      (run) => run.check_suite_id != null && !representedSuites.has(run.check_suite_id)
    )
  const conclusion = approval
    ? 'approval required'
    : actionRequired.length > 0
      ? 'action required'
      : rollup.final
        ? (rollup.verdict ?? 'completed')
        : null
  const keys = [
    ...pages.contexts.map((row) =>
      row.__typename === 'CheckRun'
        ? JSON.stringify([row.databaseId, row.status, row.conclusion, row.completedAt])
        : JSON.stringify([row.context, row.state, row.createdAt])
    ),
    ...runs.map((run) => JSON.stringify([run.id, run.run_attempt, run.status, run.conclusion])),
    ...pages.suites
      .filter((suite) => suite.conclusion === 'ACTION_REQUIRED')
      .map((suite) => JSON.stringify([suite.databaseId, suite.conclusion]))
  ].sort()
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([head, approval, keys]))
    .digest('hex')
  return { fingerprint, conclusion }
}
