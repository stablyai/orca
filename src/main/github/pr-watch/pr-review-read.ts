import { z } from 'zod'
import type { GitHubPRRefreshCandidate } from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { isBotPRComment } from '../../../shared/source-control/review-comments/pr-comment-audience'
import { readGitHubGraphQLResponse } from '../client/check/pr-check-graphql-read'
import { assertRateLimitBudget } from '../client/lookup/pr-lookup-rate-limit'
import { withPRRepository, type PRRepository } from './pr-head-check-read'
import type { PRReviewRead } from './pr-review-event-tables'

const REVIEWS_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      author { login }
      reviews(last: 100, states: [APPROVED, CHANGES_REQUESTED, COMMENTED]) {
        nodes { fullDatabaseId state submittedAt viewerDidAuthor author { __typename login } comments { totalCount } }
      }
    }
  }
}`

const VERDICTS = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes_requested',
  COMMENTED: 'commented'
} as const

const LOGIN = /^[A-Za-z0-9-]+$/u

const login = () => z.object({ __typename: z.string().optional(), login: z.string() }).nullable()
// One bad node drops itself, never the read.
const reviewsPayload = lazyZodSchema(() =>
  z.object({
    data: z.object({
      repository: z
        .object({
          pullRequest: z
            .object({
              author: login(),
              reviews: z.object({ nodes: z.array(z.unknown()) })
            })
            .nullable()
        })
        .nullable()
    })
  })
)
const reviewNode = lazyZodSchema(() =>
  z.object({
    fullDatabaseId: z.string().regex(/^\d+$/u),
    state: z.enum(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED']),
    submittedAt: z.string(),
    viewerDidAuthor: z.boolean(),
    author: login(),
    comments: z.object({ totalCount: z.number().int().nonnegative() })
  })
)

/**
 * The latest submitted reviews of a PR, in one GraphQL read. Reviews by the PR's author or by the
 * account the watch reads as are left out: those are the chat's own agent answering threads.
 * Review bots are left out too, as in the Checks panel's bot filter and the bots' PR watch.
 */
export function readPRReviews(
  candidate: GitHubPRRefreshCandidate,
  pr: PRRepository & { number: number },
  botAuthorOverrides: ReadonlySet<string>
): Promise<PRReviewRead[]> {
  return withPRRepository(candidate, pr, async (repository, options) => {
    await assertRateLimitBudget('graphql', repository, options)
    const { payload, failure } = await readGitHubGraphQLResponse(
      repository,
      options,
      REVIEWS_QUERY,
      ['-F', `number=${pr.number}`]
    )
    if (failure) {
      throw failure.error
    }
    const parsed = reviewsPayload.safeParse(payload)
    const pullRequest = parsed.success ? parsed.data.data.repository?.pullRequest : null
    // An empty read must fail, not pass for no reviews: as a first read it would become the
    // baseline, and the next read would report every review already on the PR.
    if (!pullRequest) {
      throw new Error('GitHub sent no reviews for the pull request')
    }
    return reviewsOf(pullRequest.reviews.nodes, pullRequest.author?.login, botAuthorOverrides)
  })
}

function reviewsOf(
  nodes: readonly unknown[],
  prAuthor: string | undefined,
  botAuthorOverrides: ReadonlySet<string>
): PRReviewRead[] {
  return nodes.flatMap((value): PRReviewRead[] => {
    const node = reviewNode.safeParse(value)
    if (!node.success) {
      return []
    }
    const { fullDatabaseId, state, submittedAt, viewerDidAuthor, author, comments } = node.data
    const reviewer = author?.login
    const reviewId = Number(fullDatabaseId)
    const at = Date.parse(submittedAt)
    if (
      !reviewer ||
      !LOGIN.test(reviewer) ||
      reviewer === prAuthor ||
      viewerDidAuthor ||
      isReviewBot(reviewer, author?.__typename === 'Bot', botAuthorOverrides) ||
      !Number.isSafeInteger(reviewId) ||
      Number.isNaN(at)
    ) {
      return []
    }
    return [
      {
        reviewId,
        verdict: VERDICTS[state],
        reviewer,
        comments: comments.totalCount,
        submittedAt: at
      }
    ]
  })
}

function isReviewBot(login: string, isBot: boolean, overrides: ReadonlySet<string>): boolean {
  const comment = {
    id: 0,
    author: login,
    authorAvatarUrl: '',
    body: '',
    createdAt: '',
    url: '',
    isBot
  }
  return isBotPRComment(comment, overrides)
}
