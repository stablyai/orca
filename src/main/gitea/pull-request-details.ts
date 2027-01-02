import type { GiteaPrDetails } from '#shared/source-control/gitea/gitea-pr-types'
import { requestJsonAtBase, requestJsonPageAtBase } from './api-request'
import {
  mapGiteaMergeSettings,
  mapGiteaPrSummary,
  mapGiteaReviewSummary,
  trimmedGiteaText,
  type RawGiteaPullRequest,
  type RawGiteaRepository,
  type RawGiteaReview
} from './pull-request-summary'
import { deriveGiteaCommitStatus, type RawGiteaCombinedStatus } from './pull-request-mappers'
import { readGiteaPages, resolveGiteaPrRepo, type GiteaLocalGitOptions } from './pull-request-read'

const REVIEWS_PAGE_SIZE = 50
const REVIEWS_MAX_PAGES = 5
const REQUEST_TIMEOUT_MS = 10_000

export type GiteaPullRequestDetailsArgs = {
  repoPath: string
  connectionId?: string | null
  localGitOptions?: GiteaLocalGitOptions
  number: number
}

export async function getGiteaPullRequestDetails(
  args: GiteaPullRequestDetailsArgs
): Promise<GiteaPrDetails | null> {
  const resolved = await resolveGiteaPrRepo(args.repoPath, args.connectionId, args.localGitOptions)
  if (!resolved) {
    return null
  }
  const pullsPath = `/repos/${resolved.repoPath}/pulls/${encodeURIComponent(String(args.number))}`
  const raw = await requestJsonAtBase<RawGiteaPullRequest>(
    resolved.apiBase,
    pullsPath,
    { timeoutMs: REQUEST_TIMEOUT_MS },
    true
  )
  if (!raw) {
    return null
  }
  const headSha = trimmedGiteaText(raw.head?.sha)
  // Each of these only refines the PR; a failed one leaves its part at "unknown" rather than failing the read.
  const [status, reviews, repository] = await Promise.all([
    headSha
      ? requestJsonAtBase<RawGiteaCombinedStatus>(
          resolved.apiBase,
          `/repos/${resolved.repoPath}/commits/${encodeURIComponent(headSha)}/status`,
          { timeoutMs: REQUEST_TIMEOUT_MS }
        ).then(deriveGiteaCommitStatus)
      : Promise.resolve<'neutral'>('neutral'),
    readGiteaPages(
      (page) =>
        requestJsonPageAtBase<RawGiteaReview>(resolved.apiBase, `${pullsPath}/reviews`, {
          searchParams: { page, limit: REVIEWS_PAGE_SIZE },
          timeoutMs: REQUEST_TIMEOUT_MS
        }),
      REVIEWS_PAGE_SIZE,
      REVIEWS_MAX_PAGES
    ),
    requestJsonAtBase<RawGiteaRepository>(resolved.apiBase, `/repos/${resolved.repoPath}`, {
      timeoutMs: REQUEST_TIMEOUT_MS
    })
  ])
  const summary = mapGiteaPrSummary(raw, resolved.repo, status)
  if (!summary) {
    return null
  }
  const requestedReviewers = (raw.requested_reviewers ?? []).flatMap((user) => {
    const login = trimmedGiteaText(user.login)
    return login ? [login] : []
  })
  return {
    ...summary,
    body: raw.body ?? '',
    mergedBy: trimmedGiteaText(raw.merged_by?.login) ?? trimmedGiteaText(raw.merged_by?.full_name),
    mergeCommitSha: trimmedGiteaText(raw.merge_commit_sha),
    mergeBaseSha: trimmedGiteaText(raw.merge_base),
    commentCount: raw.comments ?? 0,
    reviewCommentsCount: raw.review_comments ?? 0,
    review: mapGiteaReviewSummary(reviews.items, requestedReviewers, reviews.incomplete),
    merge: mapGiteaMergeSettings(repository)
  }
}
