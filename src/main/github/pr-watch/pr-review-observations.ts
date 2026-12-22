import { z } from 'zod'
import type { GitHubPRRefreshCandidate } from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { noteRepositoryRateLimitSpend } from '../api/rate-limit'
import { finishSource } from '../client/fetch/pr-conversation-pagination'
import { assertRateLimitBudget } from '../client/lookup/pr-lookup-rate-limit'
import { acquire, release } from '../execution/github-operation-slots'
import { withPRRepository } from './pr-head-check-read'
import { parsePRKey, type ParsedPRKey, type PRWatchServiceDeps } from './pr-watch-types'

type Source = 'comments' | 'reviews' | 'reviewThreads'

const PAGE_INFO = 'pageInfo { hasNextPage endCursor }'
const POST_FIELDS = 'id url viewerDidAuthor author { __typename login }'
const THREAD_POST_FIELDS = `${POST_FIELDS} postedAt: publishedAt`
const SOURCES = {
  comments: `${POST_FIELDS} postedAt: createdAt`,
  reviews: `${POST_FIELDS} postedAt: submittedAt`,
  reviewThreads: `id isResolved comments(first: 10) { ${PAGE_INFO} nodes { ${THREAD_POST_FIELDS} } }`
}

function reviewQuery(source?: Source): string {
  const connection = (name: Source) =>
    source && source !== name
      ? ''
      : `${name}(first: 50${source ? ', after: $cursor' : ''}) { ${PAGE_INFO} nodes { ${SOURCES[name]} } }`
  return `query($owner: String!, $repo: String!, $pr: Int!${source ? ', $cursor: String!' : ''}) {
    repository(owner: $owner, name: $repo) { pullRequest(number: $pr) {
      ${connection('comments')} ${connection('reviews')} ${connection('reviewThreads')}
    } }
  }`
}

const THREAD_REPLIES_QUERY = `query($threadId: ID!, $cursor: String!) {
  node(id: $threadId) { ... on PullRequestReviewThread {
    id isResolved comments(first: 50, after: $cursor) { ${PAGE_INFO} nodes { ${THREAD_POST_FIELDS} } }
  } }
}`

const postSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    url: z.string(),
    postedAt: z.string().nullable(),
    viewerDidAuthor: z.boolean(),
    author: z.object({ __typename: z.string(), login: z.string() }).nullable()
  })
)

function connectionSchema<T extends z.ZodType>(node: T) {
  return z.object({
    nodes: z.array(node.nullable()),
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() })
  })
}

const postsSchema = lazyZodSchema(() => connectionSchema(postSchema))
const threadSchema = lazyZodSchema(() =>
  z.object({ id: z.string(), isResolved: z.boolean(), comments: postsSchema })
)
const sourcesSchema = lazyZodSchema(() =>
  z.object({
    data: z.object({
      repository: z.object({
        pullRequest: z.object({
          comments: postsSchema.optional(),
          reviews: postsSchema.optional(),
          reviewThreads: connectionSchema(threadSchema).optional()
        })
      })
    })
  })
)
const threadResponseSchema = lazyZodSchema(() =>
  z.object({ data: z.object({ node: threadSchema }) })
)

type Post = z.infer<typeof postSchema>
export type PRReviewObservation = {
  id: string
  kind: 'comment' | 'review' | 'inline comment'
  author: string
  url: string
  postedAt: number
}

function botPosts(
  nodes: readonly (Post | null)[],
  kind: PRReviewObservation['kind']
): PRReviewObservation[] {
  return nodes.flatMap((node) => {
    if (!node || node.viewerDidAuthor || node.author?.__typename !== 'Bot' || !node.postedAt) {
      return []
    }
    const postedAt = Date.parse(node.postedAt)
    return Number.isFinite(postedAt)
      ? [{ id: node.id, author: node.author.login, kind, url: node.url, postedAt }]
      : []
  })
}

export async function readPRReviewObservations(
  read: (query: string, variables?: Record<string, string>) => Promise<string>
): Promise<PRReviewObservation[]> {
  const readSources = async (source?: Source, cursor?: string) =>
    sourcesSchema.parse(
      JSON.parse(await read(reviewQuery(source), cursor ? { cursor } : undefined))
    ).data.repository.pullRequest
  const { comments, reviews, reviewThreads } = await readSources()
  if (!comments || !reviews || !reviewThreads) {
    throw new Error('Incomplete GitHub PR review observation')
  }
  await finishSource(comments, async (cursor) => (await readSources('comments', cursor)).comments)
  await finishSource(reviews, async (cursor) => (await readSources('reviews', cursor)).reviews)
  await finishSource(
    reviewThreads,
    async (cursor) => (await readSources('reviewThreads', cursor)).reviewThreads
  )
  const results = [...botPosts(comments.nodes, 'comment'), ...botPosts(reviews.nodes, 'review')]
  for (const thread of reviewThreads.nodes) {
    if (!thread || thread.isResolved) {
      continue
    }
    let resolved = false
    await finishSource(thread.comments, async (cursor) => {
      const { data } = threadResponseSchema.parse(
        JSON.parse(await read(THREAD_REPLIES_QUERY, { threadId: thread.id, cursor }))
      )
      if (data.node.id !== thread.id) {
        throw new Error('Unexpected GitHub review thread')
      }
      resolved ||= data.node.isResolved
      return data.node.comments
    })
    if (!resolved) {
      results.push(...botPosts(thread.comments.nodes, 'inline comment'))
    }
  }
  return results
}

function fetchPRReviewObservations(
  candidate: GitHubPRRefreshCandidate,
  pr: ParsedPRKey
): Promise<PRReviewObservation[]> {
  return withPRRepository(candidate, pr, async (repository, options) => {
    await acquire()
    try {
      return await readPRReviewObservations(async (query, variables) => {
        await assertRateLimitBudget('graphql', repository, options)
        const args = ['api', 'graphql', '-f', `query=${query}`]
        if (!variables?.threadId) {
          args.push('-f', `owner=${pr.owner}`, '-f', `repo=${pr.repo}`, '-F', `pr=${pr.number}`)
        }
        for (const [name, value] of Object.entries(variables ?? {})) {
          args.push('-f', `${name}=${value}`)
        }
        noteRepositoryRateLimitSpend(repository, 'graphql', 1, options)
        return (await ghExecFileAsync(args, { ...options, host: pr.host })).stdout
      })
    } finally {
      release()
    }
  })
}

export const PR_REVIEW_READ_INTERVAL_MS = 120_000

export type PRReviewWatch = {
  candidate: GitHubPRRefreshCandidate
  lastReviewReadAt?: number
}

export async function observePRReviewPosts(
  prKey: string,
  watch: PRReviewWatch | undefined,
  settled: boolean,
  now: number,
  { database, logger }: Pick<PRWatchServiceDeps, 'database' | 'logger'>,
  isActive: () => boolean
): Promise<string[] | null> {
  const pr = parsePRKey(prKey)
  if (
    !pr ||
    !watch ||
    (!settled &&
      watch.lastReviewReadAt !== undefined &&
      now - watch.lastReviewReadAt < PR_REVIEW_READ_INTERVAL_MS)
  ) {
    return []
  }
  watch.lastReviewReadAt = now
  try {
    const posts = await fetchPRReviewObservations(watch.candidate, pr)
    return posts.length > 0 && isActive()
      ? await database.write({ kind: 'review-posts', prKey, posts })
      : []
  } catch (error) {
    logger.warn('reading PR review posts failed', { scope: 'pr-watch', prKey, error })
    return null
  }
}
