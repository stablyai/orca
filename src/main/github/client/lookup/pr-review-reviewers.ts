import { z } from 'zod'
import type {
  HostedReviewReviewer,
  HostedReviewReviewState
} from '#shared/rpc-contract/source-control/hosted-review-params'

/** Requests, latest reviews and the author, read in the same query as access so they agree. */
export const GITHUB_REVIEWER_FIELDS = `author { login }
      reviewDecision
      reviewRequests(first: 100) {
        nodes { requestedReviewer {
          __typename
          ... on User { login avatarUrl }
          ... on Bot { login avatarUrl }
          ... on Mannequin { login avatarUrl }
          ... on Team { slug combinedSlug }
        } }
        pageInfo { hasNextPage }
      }
      latestReviews(first: 100) {
        nodes { state author { login avatarUrl } }
        pageInfo { hasNextPage }
      }`

/** Built inside the caller's lazy schema, so nothing is constructed at module load. */
export function githubReviewerFields() {
  const person = z.object({ login: z.string(), avatarUrl: z.string().nullish() })
  const page = z.object({ hasNextPage: z.boolean() })
  return {
    author: z.object({ login: z.string() }).nullish(),
    reviewDecision: z.enum(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED']).nullish(),
    reviewRequests: z
      .object({
        nodes: z.array(
          z
            .object({
              requestedReviewer: z
                .union([
                  z.object({
                    __typename: z.literal('Team'),
                    slug: z.string(),
                    combinedSlug: z.string()
                  }),
                  person.extend({ __typename: z.string() }),
                  // A reviewer kind added later must not fail the whole access read.
                  z.object({ __typename: z.string() })
                ])
                .nullish()
            })
            .nullable()
        ),
        pageInfo: page
      })
      .nullish(),
    latestReviews: z
      .object({
        nodes: z.array(z.object({ state: z.string(), author: person.nullish() }).nullable()),
        pageInfo: page
      })
      .nullish()
  }
}

const STATES: Record<string, HostedReviewReviewState> = {
  APPROVED: 'APPROVED',
  CHANGES_REQUESTED: 'CHANGES_REQUESTED',
  COMMENTED: 'COMMENTED',
  DISMISSED: 'DISMISSED',
  PENDING: 'PENDING'
}

type Shape = ReturnType<typeof githubReviewerFields>
type Fields = { [K in keyof Shape]?: z.infer<Shape[K]> }

/** Null when either list overflowed one page: a partial snapshot would hide removable requests. */
export function mapGitHubReviewers(pr: Fields): HostedReviewReviewer[] | null {
  const requests = pr.reviewRequests
  const reviews = pr.latestReviews
  if (!requests || !reviews || requests.pageInfo.hasNextPage || reviews.pageInfo.hasNextPage) {
    return null
  }
  const reviewed = new Map(
    reviews.nodes.flatMap((r) =>
      r?.author
        ? [[r.author.login.toLowerCase(), { state: r.state, author: r.author }] as const]
        : []
    )
  )
  const out: HostedReviewReviewer[] = []
  const seen = new Set<string>()
  const teams = new Set<string>()
  for (const node of requests.nodes) {
    const who = node?.requestedReviewer
    if (!who) {
      return null
    }
    if (who.__typename === 'Team' && 'slug' in who) {
      const key = who.combinedSlug.toLowerCase()
      if (teams.has(key)) {
        continue
      }
      teams.add(key)
      out.push({
        kind: 'team',
        slug: who.slug,
        combinedSlug: who.combinedSlug,
        requested: true,
        state: null
      })
    } else if (
      (who.__typename === 'User' || who.__typename === 'Bot' || who.__typename === 'Mannequin') &&
      'login' in who
    ) {
      const key = who.login.toLowerCase()
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      // A re-requested reviewer keeps their last review as the badge.
      const last = reviewed.get(key)
      out.push({
        kind: 'user',
        login: who.login,
        avatarUrl: who.avatarUrl ?? '',
        requested: true,
        state: last ? (STATES[last.state] ?? null) : null
      })
    } else {
      // Unknown union members (such as EnterpriseTeam) make the requested list incomplete.
      return null
    }
  }
  for (const [key, review] of reviewed) {
    if (!seen.has(key) && review.author) {
      out.push({
        kind: 'user',
        login: review.author.login,
        avatarUrl: review.author.avatarUrl ?? '',
        requested: false,
        state: STATES[review.state] ?? null
      })
    }
  }
  return out
}
