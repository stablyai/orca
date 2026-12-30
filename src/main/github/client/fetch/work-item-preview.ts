import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { CheckStatus } from '../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity } from '../../../../shared/github/repositories/repository-identity'
import { isDefaultGitHubHost } from '../../../../shared/github/repositories/repository-identity-key'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import { repositoryRateLimitGuard } from '../../api/rate-limit'
import { extractGraphqlErrors } from '../../project-view/project-error-classification'
import { githubHostExecOptions } from '../../repositories/github-repository-host'
import {
  ghRepoExecOptions,
  githubRepoContext,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'
import {
  readGitHubGraphQLResponse,
  readWithWorkflowRunFallback
} from '../check/pr-check-graphql-read'
import { prCheckContextSchema } from '../check/pr-check-rollup'
import { withoutSupersededCheckRuns } from '../check/pr-check-superseded-runs'
import type { GhExecOptions } from '../github-exec-scope'
import { restIssueActor } from '../map/issue-actor'
import type { MainWorkItem } from '../map/work-item-field-coercion'
import { mapIssueWorkItem, mapPullRequestWorkItem } from '../map/work-item'

const COMMON_FIELDS = `number title url updatedAt
  author { __typename login avatarUrl }
  labels(first: 100) { nodes { name color } pageInfo { hasNextPage } }
  assignees(first: 100) { nodes { login avatarUrl } pageInfo { hasNextPage } }`
const numberPreviewQuery = (
  withWorkflowRun: boolean
): string => `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issueOrPullRequest(number: $number) {
      __typename
      ... on Issue { ${COMMON_FIELDS} issueState: state stateReason comments { totalCount } }
      ... on PullRequest {
        ${COMMON_FIELDS}
        pullState: state isDraft headRefName baseRefName headRefOid headRepositoryOwner { login }
        additions deletions changedFiles mergeable mergeStateStatus autoMergeRequest { enabledAt }
        statusCheckRollup {
          state
          contexts(first: 100) {
            totalCount
            pageInfo { hasNextPage }
            nodes {
              __typename
              ... on CheckRun {
                name databaseId status conclusion
                checkSuite { databaseId ${withWorkflowRun ? 'workflowRun { databaseId event workflow { databaseId } }' : ''} }
              }
              ... on StatusContext { state }
            }
          }
        }
        reviewRequests(first: 100) {
          nodes { requestedReviewer {
            __typename
            ... on User { login avatarUrl }
            ... on Bot { login avatarUrl }
            ... on Mannequin { login avatarUrl }
          } }
          pageInfo { hasNextPage }
        }
      }
    }
  }
}`

const actorSchema = lazyZodSchema(() => z.object({ login: z.string(), avatarUrl: z.string() }))
const labeledActorSchema = lazyZodSchema(() => actorSchema.extend({ __typename: z.string() }))
const connection = <T extends z.ZodType>(node: T) =>
  z.object({ nodes: z.array(node), pageInfo: z.object({ hasNextPage: z.literal(false) }) })
const commonSchema = lazyZodSchema(() =>
  z.object({
    number: z.number().int().positive(),
    title: z.string(),
    url: z.string(),
    updatedAt: z.string(),
    author: labeledActorSchema.nullable(),
    labels: connection(z.object({ name: z.string(), color: z.string().nullish() })),
    assignees: connection(actorSchema)
  })
)
const previewSchema = lazyZodSchema(() =>
  z.discriminatedUnion('__typename', [
    commonSchema.extend({
      __typename: z.literal('Issue'),
      issueState: z.enum(['OPEN', 'CLOSED']),
      stateReason: z.string().nullable().optional(),
      comments: z.object({ totalCount: z.number().int().nonnegative() })
    }),
    commonSchema.extend({
      __typename: z.literal('PullRequest'),
      pullState: z.enum(['OPEN', 'CLOSED', 'MERGED']),
      isDraft: z.boolean(),
      headRefName: z.string(),
      baseRefName: z.string(),
      headRefOid: z.string(),
      headRepositoryOwner: z.object({ login: z.string() }),
      additions: z.number(),
      deletions: z.number(),
      changedFiles: z.number(),
      mergeable: z.enum(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']),
      mergeStateStatus: z.string().nullable(),
      autoMergeRequest: z.object({ enabledAt: z.string() }).nullable(),
      statusCheckRollup: z
        .object({
          state: z.string(),
          contexts: z.object({
            totalCount: z.number().int().nonnegative(),
            pageInfo: z.object({ hasNextPage: z.boolean() }),
            nodes: z.array(prCheckContextSchema.nullable())
          })
        })
        .nullable(),
      reviewRequests: connection(
        z.object({
          requestedReviewer: z
            .union([labeledActorSchema, z.object({ __typename: z.literal('Team') })])
            .nullable()
        })
      )
    })
  ])
)
const previewResponseSchema = lazyZodSchema(() =>
  z.object({
    data: z.object({ repository: z.object({ issueOrPullRequest: previewSchema }) }),
    errors: z.array(z.unknown()).optional()
  })
)

function mapRollupState(state: string | undefined): CheckStatus | undefined {
  if (state === 'SUCCESS') {
    return 'success'
  }
  if (state === 'FAILURE' || state === 'ERROR') {
    return 'failure'
  }
  if (state === 'PENDING' || state === 'EXPECTED') {
    return 'pending'
  }
  return undefined
}

async function readNumberPreview(
  repository: GitHubRepositoryIdentity,
  number: number,
  options: GhExecOptions
): Promise<MainWorkItem | null | undefined> {
  if (
    !isDefaultGitHubHost(repository.host) ||
    repositoryRateLimitGuard(repository, 'graphql', options).blocked
  ) {
    return undefined
  }
  try {
    const { payload, failure } = await readWithWorkflowRunFallback(
      repository,
      options,
      (withWorkflowRun) =>
        readGitHubGraphQLResponse(repository, options, numberPreviewQuery(withWorkflowRun), [
          '-F',
          `number=${number}`
        ])
    )
    if (failure) {
      throw failure.error
    }
    const parsed = previewResponseSchema.parse(payload)
    const item = parsed.data.repository.issueOrPullRequest
    if (parsed.errors?.length || item.number !== number) {
      return undefined
    }
    const associations = {
      user: restIssueActor(item.author),
      labels: item.labels.nodes,
      assignees: item.assignees.nodes.map(restIssueActor)
    }
    if (item.__typename === 'Issue') {
      return mapIssueWorkItem({
        ...item,
        ...associations,
        state: item.issueState.toLowerCase(),
        comments: item.comments.totalCount
      })
    }
    const { statusCheckRollup, ...rest } = item
    const page = statusCheckRollup?.contexts
    const nodes = page?.nodes.filter((node) => node !== null) ?? []
    const checks =
      page && !page.pageInfo.hasNextPage && nodes.length === page.totalCount
        ? withoutSupersededCheckRuns(nodes, []).contexts
        : undefined
    // GitHub's own state still counts replaced runs, so without them the summary decides,
    // except that GitHub reports only neutral checks as SUCCESS.
    const onlyNeutral = checks?.every(
      (check) => check.__typename === 'CheckRun' && check.conclusion === 'NEUTRAL'
    )
    const rollupState =
      checks && checks.length < nodes.length
        ? onlyNeutral
          ? 'SUCCESS'
          : undefined
        : statusCheckRollup?.state
    const checksStatus = mapRollupState(rollupState)
    return {
      ...mapPullRequestWorkItem(
        {
          ...rest,
          ...associations,
          ...(checks ? { statusCheckRollup: checks } : {}),
          state: item.pullState,
          mergeable: item.mergeable === 'UNKNOWN' ? null : item.mergeable,
          reviewRequests: item.reviewRequests.nodes.map(({ requestedReviewer }) =>
            requestedReviewer && 'login' in requestedReviewer
              ? restIssueActor(requestedReviewer)
              : requestedReviewer
          )
        },
        repository
      ),
      ...(checksStatus ? { checksStatus } : {})
    }
  } catch (error) {
    const { stdout, stderr } = extractExecError(error)
    const errors = extractGraphqlErrors(stderr, stdout)
    return errors.length &&
      errors.every(
        ({ type, path }) =>
          type === 'NOT_FOUND' &&
          path?.length === 2 &&
          path[0] === 'repository' &&
          path[1] === 'issueOrPullRequest'
      )
      ? null
      : undefined
  }
}

export async function fetchWorkItemPreview(
  repoPath: string,
  ownerRepo: GitHubRepositoryIdentity,
  number: number,
  type: 'issue' | 'pr',
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  signal?: AbortSignal
): Promise<MainWorkItem | null> {
  const ghOptions = {
    signal,
    ...ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions)),
    ...githubHostExecOptions(ownerRepo)
  }
  const base = `repos/${ownerRepo.owner}/${ownerRepo.repo}`
  // Single GraphQL preview resolves bare #N links and fetches PR CI rollup state without extra REST calls.
  const preview = await readNumberPreview(ownerRepo, number, ghOptions)
  if (signal?.aborted) {
    return null
  }
  if (preview !== undefined) {
    return type === 'pr' && preview?.type === 'issue' ? null : preview
  }
  if (type === 'issue') {
    const { stdout } = await ghExecFileAsync(['api', `${base}/issues/${number}`], ghOptions)
    const item: Record<string, unknown> = JSON.parse(stdout)
    if (!('pull_request' in item)) {
      return mapIssueWorkItem(item, ownerRepo)
    }
  }
  const { stdout } = await ghExecFileAsync(['api', `${base}/pulls/${number}`], ghOptions)
  const pull: Record<string, unknown> = JSON.parse(stdout)
  return mapPullRequestWorkItem(pull, ownerRepo)
}
