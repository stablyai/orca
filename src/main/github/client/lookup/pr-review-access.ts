import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type {
  HostedReviewPropertiesParams,
  HostedReviewPropertiesResult
} from '#shared/rpc-contract/source-control/hosted-review-params'
import { acquire, release } from '../../execution/github-operation-slots'
import { resolveGitHubRepoExecution } from '../../repositories/github-api-repository'
import type { LocalGitExecOptions } from '../../repositories/github-repository-identity'
import { readGitHubGraphQLResponse } from '../check/pr-check-graphql-read'
import {
  GITHUB_REVIEWER_FIELDS,
  githubReviewerFields,
  mapGitHubReviewers
} from './pr-review-reviewers'

const reviewAccessQuery = (
  includeReviewers: boolean
) => `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    viewerPermission
    pullRequest(number: $number) {
      number viewerCanClose viewerCanReopen viewerCanUpdate viewerCanLabel
      labels(first: 100) { nodes { name color } pageInfo { hasNextPage } }
      ${includeReviewers ? GITHUB_REVIEWER_FIELDS : ''}
    }
  }
}`

const graphQLErrorsSchema = lazyZodSchema(() =>
  z.object({
    errors: z
      .array(z.object({ type: z.string().nullish(), message: z.string().nullish() }))
      .nullish()
  })
)

function isReviewerScopeError(payload: unknown): boolean {
  const parsed = graphQLErrorsSchema.safeParse(payload)
  const errors = parsed.success ? (parsed.data.errors ?? []) : []
  return (
    errors.length > 0 &&
    errors.every(
      ({ type, message }) =>
        type === 'INSUFFICIENT_SCOPES' &&
        (/'(?:slug|combinedSlug)'/.test(message ?? '') ||
          /\bread:(?:org|discussion)\b/.test(message ?? ''))
    )
  )
}

const REVIEW_REQUESTER_PERMISSIONS = new Set(['TRIAGE', 'MODERATE', 'WRITE', 'MAINTAIN', 'ADMIN'])

function canRequestGitHubReviewers(viewerPermission: string | null): boolean | null {
  if (viewerPermission === null) {
    return null
  }
  if (REVIEW_REQUESTER_PERMISSIONS.has(viewerPermission)) {
    return true
  }
  return viewerPermission === 'READ' ? false : null
}

const reviewAccessResponse = lazyZodSchema(() =>
  z.object({
    errors: z.array(z.unknown()).length(0).optional(),
    data: z.object({
      repository: z.object({
        viewerPermission: z.string().nullable(),
        pullRequest: z.object({
          number: z.number(),
          viewerCanClose: z.boolean(),
          viewerCanReopen: z.boolean(),
          viewerCanUpdate: z.boolean(),
          viewerCanLabel: z.boolean(),
          labels: z
            .object({
              nodes: z.array(z.object({ name: z.string(), color: z.string() })),
              pageInfo: z.object({ hasNextPage: z.boolean() })
            })
            .nullish(),
          ...githubReviewerFields()
        })
      })
    })
  })
)

export async function readGitHubReviewAccess(
  repoPath: string,
  target: Extract<HostedReviewPropertiesParams['target'], { provider: 'github' }>,
  connectionId: string | null,
  localGitOptions?: LocalGitExecOptions
): Promise<HostedReviewPropertiesResult> {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    target.prRepo,
    connectionId,
    localGitOptions
  )
  if (!ownerRepo) {
    throw new Error('Could not resolve the GitHub pull request repository.')
  }

  await acquire()
  try {
    let { payload, failure } = await readGitHubGraphQLResponse(
      ownerRepo,
      ghOptions,
      reviewAccessQuery(true),
      ['-F', `number=${target.number}`]
    )
    // Classic repo-only tokens lack read:org for Team.slug; retry without reviewer fields.
    if (isReviewerScopeError(payload)) {
      ;({ payload, failure } = await readGitHubGraphQLResponse(
        ownerRepo,
        ghOptions,
        reviewAccessQuery(false),
        ['-F', `number=${target.number}`]
      ))
    }
    if (failure) {
      throw failure.error
    }
    const result = reviewAccessResponse.safeParse(payload)
    if (!result.success || result.data.data.repository.pullRequest.number !== target.number) {
      throw new Error('Could not read access for this GitHub pull request.')
    }
    const { pullRequest, viewerPermission } = result.data.data.repository
    const labels = pullRequest.labels
    const reviewers = mapGitHubReviewers(pullRequest)
    return {
      ...(reviewers ? { reviewers } : {}),
      author: pullRequest.author?.login ?? null,
      ...(pullRequest.reviewDecision !== undefined
        ? { reviewDecision: pullRequest.reviewDecision }
        : {}),
      // A list that doesn't fit one page is left out rather than shown incomplete.
      ...(labels && !labels.pageInfo.hasNextPage ? { labels: labels.nodes } : {}),
      canClose: pullRequest.viewerCanClose,
      canReopen: pullRequest.viewerCanReopen,
      canChangeDraft: pullRequest.viewerCanUpdate,
      canEditLabels: pullRequest.viewerCanLabel,
      canRequestReviewers: canRequestGitHubReviewers(viewerPermission),
      allowsMultipleReviewers: true
    }
  } finally {
    release()
  }
}
