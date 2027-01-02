import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type {
  GitHubAssignableUser,
  GitHubPRFileViewedState
} from '#shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { GitHubPRViewerReview } from '#shared/github/pull-requests/pr-review-submission'
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import {
  ghRepoExecOptions,
  githubRepoContext,
  type LocalGitExecOptions
} from '../../repositories/github-repository-identity'

import { githubHostExecOptions } from '../../repositories/github-repository-host'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../../api/rate-limit'
import { getWorkItemParticipants } from '../../work-items/work-item-participants'
import { githubBodyImageCandidates } from '../../attachments/body-image-urls'
import type { PRDetailMetadata } from './pull-request-file-data'
import { detailContextQuery } from './pull-request-detail-query'

const envelopeSchema = lazyZodSchema(() =>
  z.object({
    data: z
      .object({
        repository: z
          .object({
            pullRequest: z.record(z.string(), z.unknown()).nullish(),
            viewedPullRequest: z.record(z.string(), z.unknown()).nullish()
          })
          .nullish()
      })
      .nullish(),
    errors: z
      .array(z.object({ path: z.array(z.union([z.string(), z.number()])).optional() }))
      .optional()
  })
)
const participantsSchema = lazyZodSchema(() =>
  z.object({
    nodes: z.array(
      z.object({ login: z.string(), avatarUrl: z.string(), name: z.string().nullish() }).nullable()
    )
  })
)
const opinionatedReviewsSchema = lazyZodSchema(() =>
  z.object({
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }).optional(),
    nodes: z.array(
      z
        .object({
          state: z.string(),
          viewerDidAuthor: z.boolean().nullish().catch(undefined),
          author: z.object({ login: z.string() }).nullable()
        })
        .nullable()
    )
  })
)
const metadataSchema = lazyZodSchema(() =>
  z.object({
    body: z.string(),
    headRefOid: z.string().min(1),
    baseRefOid: z.string().min(1)
  })
)
const filesSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    files: z.object({
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }),
      nodes: z.array(
        z
          .object({
            path: z.string(),
            additions: z.number().catch(0),
            deletions: z.number().catch(0),
            viewerViewedState: z.enum(['VIEWED', 'UNVIEWED', 'DISMISSED']).nullable()
          })
          .nullable()
      )
    })
  })
)

export type PRFileViewedStatesResult = {
  pullRequestId: string
  viewedStates: Map<string, GitHubPRFileViewedState>
  lineCounts: Map<string, { additions: number; deletions: number }>
}
type PRDetailContext = {
  participants: GitHubAssignableUser[]
  viewedStates: PRFileViewedStatesResult | null
  /** Approvals and change requests GitHub still counts, by reviewer login. */
  standingVerdicts?: Map<string, string>
  viewerReview?: GitHubPRViewerReview
  metadata?: PRDetailMetadata
  /** The body has attachments, whose URLs only the REST read's rendered body carries. */
  needsRenderedBody?: boolean
}

function sourceFailed(
  envelope: z.infer<typeof envelopeSchema>,
  alias: 'pullRequest' | 'viewedPullRequest',
  ...fields: string[]
): boolean {
  return Boolean(
    envelope.errors?.some(
      ({ path }) =>
        !path?.length ||
        path[0] !== 'repository' ||
        (path[1] !== 'pullRequest' && path[1] !== 'viewedPullRequest') ||
        (path[1] === alias &&
          (path.length < 3 || (typeof path[2] === 'string' && fields.includes(path[2]))))
    )
  )
}

function detailGhOptions(
  repoPath: string,
  repository: GitHubApiRepository,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions
) {
  return {
    ...ghRepoExecOptions(githubRepoContext(repoPath, connectionId, localGitOptions)),
    ...githubHostExecOptions(repository)
  }
}

type DetailEnvelope = z.infer<typeof envelopeSchema>
type PullRequestFields = NonNullable<
  NonNullable<DetailEnvelope['data']>['repository']
>['pullRequest']

async function fetchDetailPage(
  repository: GitHubApiRepository,
  prNumber: number,
  ghOptions: ReturnType<typeof detailGhOptions>,
  page: { firstPage: boolean; readingReviews: boolean; cursor: string | null | undefined }
): Promise<DetailEnvelope> {
  const args = [
    'api',
    'graphql',
    '-f',
    `query=${detailContextQuery(page.firstPage, page.readingReviews)}`,
    '-f',
    `owner=${repository.owner}`,
    '-f',
    `repo=${repository.repo}`,
    '-F',
    `number=${prNumber}`
  ]
  if (page.cursor) {
    args.push('-f', `after=${page.cursor}`)
  }
  noteRepositoryRateLimitSpend(repository, 'graphql', 1, ghOptions)
  let stdout: string
  try {
    stdout = (await ghExecFileAsync(args, ghOptions)).stdout
  } catch (error) {
    const partial = extractExecError(error).stdout
    if (!partial) {
      throw error
    }
    stdout = partial
  }
  return envelopeSchema.parse(JSON.parse(stdout))
}

function addFirstPageFields(
  result: Partial<PRDetailContext>,
  envelope: DetailEnvelope,
  pr: PullRequestFields
): void {
  const participants = participantsSchema.safeParse(pr?.participants)
  if (participants.success && !sourceFailed(envelope, 'pullRequest', 'participants')) {
    result.participants = participants.data.nodes.flatMap((user) =>
      user?.login ? [{ ...user, name: user.name ?? null }] : []
    )
  }
  if (typeof pr?.viewerDidAuthor === 'boolean') {
    result.viewerReview = { didAuthor: pr.viewerDidAuthor }
  }
  const metadata = metadataSchema.safeParse(pr)
  if (
    metadata.success &&
    !sourceFailed(envelope, 'pullRequest', 'body', 'headRefOid', 'baseRefOid')
  ) {
    const { body, headRefOid, baseRefOid } = metadata.data
    result.metadata = { body, headSha: headRefOid, baseSha: baseRefOid }
    result.needsRenderedBody = githubBodyImageCandidates(body).size > 0
  }
}

/** Adds one page of standing verdicts; returns where to look on for the viewer's own review. */
function addStandingVerdicts(
  result: Partial<PRDetailContext>,
  envelope: DetailEnvelope,
  pr: PullRequestFields,
  previousCursor: string | undefined
): string | undefined {
  const reviews = opinionatedReviewsSchema.safeParse(pr?.latestOpinionatedReviews)
  if (!reviews.success || sourceFailed(envelope, 'pullRequest', 'latestOpinionatedReviews')) {
    return undefined
  }
  const { nodes, pageInfo } = reviews.data
  result.standingVerdicts ??= new Map()
  for (const review of nodes) {
    if (review?.author && ['APPROVED', 'CHANGES_REQUESTED'].includes(review.state)) {
      result.standingVerdicts.set(review.author.login, review.state)
    }
  }
  if (!result.viewerReview) {
    return undefined
  }
  const own = nodes.find((review) => review?.viewerDidAuthor)
  if (own || pageInfo?.hasNextPage === false) {
    result.viewerReview.approved = own?.state === 'APPROVED'
    return undefined
  }
  return pageInfo?.endCursor && pageInfo.endCursor !== previousCursor
    ? pageInfo.endCursor
    : undefined
}

function addFilePage(
  states: Pick<PRFileViewedStatesResult, 'viewedStates' | 'lineCounts'>,
  nodes: z.infer<typeof filesSchema>['files']['nodes']
): void {
  for (const file of nodes) {
    if (file?.path) {
      states.lineCounts.set(file.path, { additions: file.additions, deletions: file.deletions })
    }
    if (file?.path && file.viewerViewedState) {
      states.viewedStates.set(file.path, file.viewerViewedState)
    }
  }
}

async function readPRDetailContext(
  repoPath: string,
  prNumber: number,
  repository: GitHubApiRepository | null,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions
): Promise<Partial<PRDetailContext>> {
  if (!repository) {
    return {}
  }
  const ghOptions = detailGhOptions(repoPath, repository, connectionId, localGitOptions)
  const result: Partial<PRDetailContext> = {}
  const viewedStates = new Map<string, GitHubPRFileViewedState>()
  const lineCounts: PRFileViewedStatesResult['lineCounts'] = new Map()
  let after: string | null = null
  let reviewCursor: string | undefined
  try {
    // Three file pages, plus up to ten additional pages to locate the viewer's verdict.
    for (let pageIndex = 0; pageIndex < 13; pageIndex++) {
      if (repositoryRateLimitGuard(repository, 'graphql', ghOptions).blocked) {
        break
      }
      const firstPage = pageIndex === 0
      const readingReviews = !after && !!reviewCursor
      const envelope = await fetchDetailPage(repository, prNumber, ghOptions, {
        firstPage,
        readingReviews,
        cursor: after ?? reviewCursor
      })
      const pr = envelope.data?.repository?.pullRequest
      if (firstPage) {
        addFirstPageFields(result, envelope, pr)
      }
      if (firstPage || readingReviews) {
        const previousCursor = reviewCursor
        reviewCursor = addStandingVerdicts(result, envelope, pr, previousCursor)
        if (previousCursor) {
          if (reviewCursor) {
            continue
          }
          break
        }
      }
      const files = filesSchema.safeParse(envelope.data?.repository?.viewedPullRequest)
      if (!files.success || sourceFailed(envelope, 'viewedPullRequest', 'files', 'id')) {
        break
      }
      addFilePage({ viewedStates, lineCounts }, files.data.files.nodes)
      const page = files.data.files.pageInfo
      if (!page.hasNextPage || pageIndex === 2) {
        result.viewedStates = { pullRequestId: files.data.id, viewedStates, lineCounts }
        if (reviewCursor) {
          after = null
          continue
        }
        break
      }
      if (!page.endCursor || page.endCursor === after) {
        break
      }
      after = page.endCursor
    }
  } catch {
    // A failed file page must not discard participants from the first page.
  }
  return result
}

export async function getPRDetailContext(
  repoPath: string,
  prNumber: number,
  repository: GitHubApiRepository | null,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<PRDetailContext> {
  const context = await readPRDetailContext(
    repoPath,
    prNumber,
    repository,
    connectionId,
    localGitOptions
  )
  const participants =
    context.participants ??
    (await getWorkItemParticipants(
      repoPath,
      { number: prNumber, type: 'pr' },
      repository,
      connectionId,
      localGitOptions
    ))
  return {
    participants,
    viewedStates: context.viewedStates ?? null,
    standingVerdicts: context.standingVerdicts,
    viewerReview: context.viewerReview,
    metadata: context.metadata,
    needsRenderedBody: context.needsRenderedBody
  }
}

/** GitHub's latest review can be a comment left after a verdict that still counts. */
export function withStandingReviewVerdicts<T extends Pick<GitHubWorkItem, 'latestReviews'>>(
  item: T,
  verdicts: Map<string, string> | undefined
): T {
  if (!verdicts?.size || !item.latestReviews) {
    return item
  }
  return {
    ...item,
    latestReviews: item.latestReviews.map((review) =>
      review.state === 'COMMENTED'
        ? { ...review, state: verdicts.get(review.login) ?? review.state }
        : review
    )
  }
}
