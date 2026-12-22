import { z } from 'zod'
import type { GitHubPRRefreshCandidate } from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import { noteRepositoryRateLimitSpend } from '../api/rate-limit'
import { finishSource } from '../client/fetch/pr-conversation-pagination'
import { assertRateLimitBudget } from '../client/lookup/pr-lookup-rate-limit'
import { acquire, release } from '../execution/github-operation-slots'
import { withPRRepository } from './pr-head-check-read'
import type { ParsedPRKey } from './pr-watch-types'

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
  z.object({
    id: z.string(),
    isResolved: z.boolean(),
    comments: postsSchema.optional().catch(undefined)
  })
)
const sourcesSchema = lazyZodSchema(() =>
  z.object({
    errors: z.array(z.unknown()).optional(),
    data: z.object({
      repository: z.object({
        pullRequest: z.object({
          comments: postsSchema.nullish().catch(undefined),
          reviews: postsSchema.nullish().catch(undefined),
          reviewThreads: connectionSchema(threadSchema).nullish().catch(undefined)
        })
      })
    })
  })
)
const threadResponseSchema = lazyZodSchema(() =>
  z.object({ errors: z.array(z.unknown()).optional(), data: z.object({ node: threadSchema }) })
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

type SavePosts = (posts: PRReviewObservation[]) => Promise<void>
export async function readPRReviewObservations(
  read: (query: string, variables?: Record<string, string>) => Promise<string>,
  save: SavePosts
): Promise<void> {
  const errors: unknown[] = []
  const readPage = async <T>(
    schema: z.ZodType<{ errors?: unknown[]; data: T }>,
    query: string,
    variables?: Record<string, string>
  ): Promise<T> => {
    const page = await read(query, variables).then(
      (stdout) => schema.parse(JSON.parse(stdout)),
      (error: unknown) => {
        // gh exits nonzero even when GraphQL returned usable data alongside errors.
        try {
          const partial = schema.parse(JSON.parse(extractExecError(error).stdout))
          if (partial.errors?.length) {
            return partial
          }
        } catch {
          throw error
        }
        throw error
      }
    )
    if (page.errors?.length) {
      errors.push(new Error('GitHub returned partial PR review data'))
    }
    return page.data
  }
  const readSources = async (source?: Source, cursor?: string) =>
    (await readPage(sourcesSchema, reviewQuery(source), cursor ? { cursor } : undefined)).repository
      .pullRequest
  const { comments, reviews, reviewThreads } = await readSources()
  if (!comments || !reviews || !reviewThreads) {
    errors.push(new Error('Incomplete GitHub PR review observation'))
  }
  await save([
    ...botPosts(comments?.nodes ?? [], 'comment'),
    ...botPosts(reviews?.nodes ?? [], 'review')
  ])
  const attempt = async (work: () => Promise<void>) => {
    try {
      await work()
    } catch (error) {
      errors.push(error)
    }
  }
  await attempt(() =>
    finishSource(comments ?? undefined, async (cursor) => {
      const { comments: page } = await readSources('comments', cursor)
      if (page) {
        await save(botPosts(page.nodes, 'comment'))
      }
      return page ?? undefined
    })
  )
  await attempt(() =>
    finishSource(reviews ?? undefined, async (cursor) => {
      const { reviews: page } = await readSources('reviews', cursor)
      if (page) {
        await save(botPosts(page.nodes, 'review'))
      }
      return page ?? undefined
    })
  )
  const readThreads = async (
    nodes: readonly (z.infer<typeof threadSchema> | null)[]
  ): Promise<void> => {
    for (const thread of nodes) {
      if (!thread || thread.isResolved) {
        continue
      }
      const { comments } = thread
      if (!comments) {
        errors.push(new Error('Incomplete GitHub review thread comments'))
        continue
      }
      let resolved = false
      await attempt(() =>
        finishSource(comments, async (cursor) => {
          const { node } = await readPage(threadResponseSchema, THREAD_REPLIES_QUERY, {
            threadId: thread.id,
            cursor
          })
          if (node.id !== thread.id) {
            throw new Error('Unexpected GitHub review thread')
          }
          resolved ||= node.isResolved
          return node.comments
        })
      )
      if (!resolved) {
        await attempt(() => save(botPosts(comments.nodes, 'inline comment')))
      }
    }
  }
  await readThreads(reviewThreads?.nodes ?? [])
  await attempt(() =>
    finishSource(reviewThreads ?? undefined, async (cursor) => {
      const { reviewThreads: page } = await readSources('reviewThreads', cursor)
      if (page) {
        await readThreads(page.nodes)
      }
      return page ?? undefined
    })
  )
  if (errors.length > 0) {
    throw new AggregateError(errors, 'Reading GitHub PR conversation was incomplete')
  }
}

export function fetchPRReviewObservations(
  candidate: GitHubPRRefreshCandidate,
  pr: ParsedPRKey,
  save: SavePosts
): Promise<void> {
  return withPRRepository(candidate, pr, (repository, options) =>
    readPRReviewObservations(async (query, variables) => {
      await acquire()
      try {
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
      } finally {
        release()
      }
    }, save)
  )
}
