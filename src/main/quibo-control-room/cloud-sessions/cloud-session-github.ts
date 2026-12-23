import { z } from 'zod'
import {
  cloudSessionIdsInCommit,
  type QuiboCloudSessionStatus
} from '../../../shared/quibo/cloud-session'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import type { CloudSessionRecord } from './cloud-session-store'

const BRANCH_PREFIX = 'claude/'
const MAX_BRANCHES = 30
const GH_TIMEOUT_MS = 5_000

export type CloudSessionWork = Pick<
  CloudSessionRecord,
  'status' | 'branch' | 'prNumber' | 'pullRequest'
>

const PULL_REQUEST_FIELDS = `fragment pr on PullRequest {
  number state isDraft isCrossRepository headRefName createdAt
  commits(last: 10) { nodes { commit { message } } }
}`

// Only for known pull requests: checks are slow to read for the whole recent list.
const STATUS_FIELDS = `fragment status on PullRequest {
  reviewDecision
  latestOpinionatedReviews(first: 50) { nodes { state } }
  head: commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}`

const PullRequestSchema = lazyZodSchema(() =>
  z.object({
    number: z.number(),
    state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
    isDraft: z.boolean(),
    isCrossRepository: z.boolean(),
    headRefName: z.string(),
    createdAt: z.string(),
    commits: z.object({ nodes: z.array(z.object({ commit: z.object({ message: z.string() }) })) })
  })
)
type PullRequest = z.infer<typeof PullRequestSchema>

const KnownPullRequestSchema = lazyZodSchema(() =>
  PullRequestSchema.extend({
    reviewDecision: z.string().nullable(),
    latestOpinionatedReviews: z
      .object({ nodes: z.array(z.object({ state: z.string() })) })
      .nullable(),
    head: z.object({
      nodes: z.array(
        z.object({
          commit: z.object({ statusCheckRollup: z.object({ state: z.string() }).nullable() })
        })
      )
    })
  })
)

const CI: Record<string, 'passing' | 'failing' | 'pending'> = {
  SUCCESS: 'passing',
  FAILURE: 'failing',
  ERROR: 'failing',
  PENDING: 'pending',
  EXPECTED: 'pending'
}
const REVIEW: Record<string, 'approved' | 'changes' | 'pending'> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes',
  REVIEW_REQUIRED: 'pending'
}

/** GitHub decides only where a branch rule asks for reviews; elsewhere the reviews themselves do. */
function pullRequestDetails(
  pr: z.infer<typeof KnownPullRequestSchema>
): NonNullable<CloudSessionWork['pullRequest']> {
  const rollup = pr.head.nodes[0]?.commit.statusCheckRollup
  const given = pr.latestOpinionatedReviews?.nodes.map(({ state }) => state)
  const own = given?.includes('CHANGES_REQUESTED')
    ? 'changes'
    : given?.includes('APPROVED')
      ? 'approved'
      : 'none'
  return {
    ci: CI[rollup?.state ?? ''] ?? null,
    checks: rollup === null ? 0 : null,
    review: REVIEW[pr.reviewDecision ?? ''] ?? (given ? own : null)
  }
}

const WorkReplySchema = lazyZodSchema(() =>
  z.object({
    data: z.object({
      recent: z.object({ nodes: z.array(PullRequestSchema) }),
      known: z.record(z.string(), KnownPullRequestSchema.nullable()).optional(),
      repository: z.object({ refs: z.object({ nodes: z.array(z.object({ name: z.string() })) }) })
    })
  })
)

const BranchReplySchema = lazyZodSchema(() =>
  z.object({
    data: z.object({
      repository: z.object({
        defaultBranchRef: z.record(
          z.string(),
          z
            .object({
              commits: z.object({ nodes: z.array(z.object({ message: z.string() })) })
            })
            .nullable()
        )
      })
    })
  })
)

async function queryGitHub<T>(
  schema: z.ZodType<T>,
  query: string,
  variables: Record<string, string>
): Promise<T> {
  const fields = Object.entries(variables).flatMap(([name, value]) => ['-f', `${name}=${value}`])
  const { stdout } = await ghExecFileAsync(['api', 'graphql', '-f', `query=${query}`, ...fields], {
    host: 'github.com',
    idempotent: true,
    timeout: GH_TIMEOUT_MS
  })
  return schema.parse(JSON.parse(stdout))
}

function pullRequestStatus(pr: PullRequest): QuiboCloudSessionStatus {
  if (pr.state === 'MERGED') {
    return 'merged'
  }
  if (pr.state === 'CLOSED') {
    return 'closed'
  }
  return pr.isDraft ? 'draft' : 'open'
}

/** An open PR first, then the newest: a session can open more than one. */
function comparePullRequests(a: PullRequest, b: PullRequest): number {
  return (
    Number(b.state === 'OPEN') - Number(a.state === 'OPEN') ||
    b.createdAt.localeCompare(a.createdAt)
  )
}

async function readBranchSessions(
  owner: string,
  name: string,
  branches: readonly string[]
): Promise<Map<string, string>> {
  const params = branches.map((_, i) => `$b${i}: String!`).join(', ')
  // Why compare: a branch's own history also holds main's commits, which name other sessions.
  const compares = branches
    .map((_, i) => `b${i}: compare(headRef: $b${i}) { commits(last: 10) { nodes { message } } }`)
    .join('\n')
  const reply = await queryGitHub(
    BranchReplySchema,
    `query($owner: String!, $name: String!, ${params}) {
      repository(owner: $owner, name: $name) { defaultBranchRef { ${compares} } }
    }`,
    { owner, name, ...Object.fromEntries(branches.map((branch, i) => [`b${i}`, branch])) }
  )
  const bySession = new Map<string, string>()
  branches.forEach((branch, i) => {
    const commits = reply.data.repository.defaultBranchRef[`b${i}`]?.commits.nodes ?? []
    for (const id of commits.flatMap((commit) => cloudSessionIdsInCommit(commit.message))) {
      if (!bySession.has(id)) {
        bySession.set(id, branch)
      }
    }
  })
  return bySession
}

/** Finds each session's branch and PR by the session link in its commits. Throws when GitHub cannot be read. */
export async function readCloudSessionWork(
  repo: string,
  records: readonly Pick<CloudSessionRecord, 'id' | 'prNumber'>[]
): Promise<Map<string, CloudSessionWork>> {
  const [owner, name] = repo.split('/')
  const numbers = [...new Set(records.flatMap((record) => record.prNumber ?? []))]
  // Known PRs are read by number, so an old one that left the recent list keeps its real state.
  const known = numbers
    .map((n) => `p${n}: pullRequest(number: ${n}) { ...pr ...status }`)
    .join('\n')
  const { data } = await queryGitHub(
    WorkReplySchema,
    `query($owner: String!, $name: String!, $search: String!) {
      recent: search(query: $search, type: ISSUE, first: 50) { nodes { ...pr } }
      ${known && `known: repository(owner: $owner, name: $name) { ${known} }`}
      repository(owner: $owner, name: $name) {
        refs(refPrefix: "refs/heads/${BRANCH_PREFIX}", first: ${MAX_BRANCHES},
          orderBy: { field: TAG_COMMIT_DATE, direction: DESC }) { nodes { name } }
      }
    }
    ${PULL_REQUEST_FIELDS}
    ${known && STATUS_FIELDS}`,
    { owner, name, search: `repo:${repo} is:pr head:${BRANCH_PREFIX} sort:created-desc` }
  )
  const details = new Map(
    Object.values(data.known ?? {}).flatMap((pr) =>
      pr ? [[pr.number, pullRequestDetails(pr)] as const] : []
    )
  )
  const pullRequests = [...data.recent.nodes, ...Object.values(data.known ?? {})]
    .filter((pr) => pr !== null)
    .filter((pr) => !pr.isCrossRepository)
    .sort(comparePullRequests)

  const work = new Map<string, CloudSessionWork>()
  for (const pr of pullRequests) {
    for (const id of pr.commits.nodes.flatMap((n) => cloudSessionIdsInCommit(n.commit.message))) {
      if (!work.has(id)) {
        work.set(id, {
          status: pullRequestStatus(pr),
          branch: pr.headRefName,
          prNumber: pr.number,
          pullRequest: details.get(pr.number)
        })
      }
    }
  }

  const withPullRequest = new Set(pullRequests.map((pr) => pr.headRefName))
  const loose = data.repository.refs.nodes
    .map((ref) => `${BRANCH_PREFIX}${ref.name}`)
    .filter((branch) => !withPullRequest.has(branch))
  if (loose.length > 0 && records.some((record) => !work.has(record.id))) {
    for (const [id, branch] of await readBranchSessions(owner, name, loose)) {
      if (!work.has(id)) {
        work.set(id, { status: 'branch', branch, prNumber: null })
      }
    }
  }
  return work
}
