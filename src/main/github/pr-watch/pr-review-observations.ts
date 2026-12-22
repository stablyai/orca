import { z } from 'zod'
import type { GitHubPRRefreshCandidate } from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { noteRepositoryRateLimitSpend } from '../api/rate-limit'
import { finishSource } from '../client/fetch/pr-conversation-pagination'
import { assertRateLimitBudget } from '../client/lookup/pr-lookup-rate-limit'
import { acquire, release } from '../execution/github-operation-slots'
import { withPRRepository } from './pr-head-check-read'
import { orderPRWatchOutcome } from './pr-watch-outcome-order'
import {
  parsePRKey,
  prWatchCandidate,
  type ParsedPRKey,
  type PRWatchServiceDeps
} from './pr-watch-types'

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

type SavePosts = (posts: PRReviewObservation[]) => Promise<void>

export async function readPRReviewObservations(
  read: (query: string, variables?: Record<string, string>) => Promise<string>,
  save: SavePosts
): Promise<void> {
  const readSources = async (source?: Source, cursor?: string) =>
    sourcesSchema.parse(
      JSON.parse(await read(reviewQuery(source), cursor ? { cursor } : undefined))
    ).data.repository.pullRequest
  const { comments, reviews, reviewThreads } = await readSources()
  if (!comments || !reviews || !reviewThreads) {
    throw new Error('Incomplete GitHub PR review observation')
  }
  await save([...botPosts(comments.nodes, 'comment'), ...botPosts(reviews.nodes, 'review')])
  await finishSource(comments, async (cursor) => {
    const { comments: page } = await readSources('comments', cursor)
    if (page) {
      await save(botPosts(page.nodes, 'comment'))
    }
    return page
  })
  await finishSource(reviews, async (cursor) => {
    const { reviews: page } = await readSources('reviews', cursor)
    if (page) {
      await save(botPosts(page.nodes, 'review'))
    }
    return page
  })
  await finishSource(
    reviewThreads,
    async (cursor) => (await readSources('reviewThreads', cursor)).reviewThreads
  )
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
      await save(botPosts(thread.comments.nodes, 'inline comment'))
    }
  }
}

function fetchPRReviewObservations(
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

export const PR_REVIEW_READ_INTERVAL_MS = 120_000

export type PRReviewWatch = {
  candidate: GitHubPRRefreshCandidate
  lastReviewReadAt?: number
}

export class PRReviewScanQueue {
  private readonly scans = new Map<string, Promise<unknown>>()
  private readonly newest = new Map<string, { watch: PRReviewWatch; settled: boolean }>()

  constructor(
    private readonly deps: Pick<PRWatchServiceDeps, 'database' | 'logger' | 'chatWorkspace'>,
    private readonly now: () => number,
    private readonly windowMs: number,
    private readonly owe: (chatIds: string[]) => void
  ) {}

  start(
    prKey: string,
    watch: PRReviewWatch,
    settled: boolean,
    active: () => PRReviewWatch | undefined,
    finish: (complete: boolean) => Promise<void>
  ): Promise<void> {
    const existing = this.newest.get(prKey)
    if (existing?.watch === watch && (existing.settled || !settled)) {
      return Promise.resolve()
    }
    const next = { watch, settled }
    this.newest.set(prKey, next)
    return orderPRWatchOutcome(this.scans, prKey, async () => {
      if (this.newest.get(prKey) !== next) {
        return
      }
      try {
        if (active() !== watch) {
          return
        }
        const now = this.now()
        const complete = await observePRReviewPosts(
          prKey,
          watch,
          settled,
          { now, since: now - this.windowMs },
          this.deps,
          () => active() !== undefined,
          this.owe
        )
        if (settled && active() === watch) {
          await finish(complete)
        }
      } finally {
        if (this.newest.get(prKey) === next) {
          this.newest.delete(prKey)
        }
      }
    })
  }
}

async function reviewOwnerScopes(
  prKey: string,
  prNumber: number,
  since: number,
  { database, chatWorkspace }: Pick<PRWatchServiceDeps, 'database' | 'chatWorkspace'>
): Promise<{ candidate: GitHubPRRefreshCandidate; chatIds: string[] }[]> {
  const scopes = new Map<string, { candidate: GitHubPRRefreshCandidate; chatIds: string[] }>()
  for (const chatId of await database.read({ kind: 'review-owners', prKey, since })) {
    const workspace = await chatWorkspace(chatId)
    if (!workspace || workspace === 'not-git' || workspace.connectionId) {
      continue
    }
    const key = JSON.stringify([workspace.repoPath, workspace.wslDistro ?? null])
    const scope = scopes.get(key) ?? {
      candidate: prWatchCandidate(workspace, prNumber),
      chatIds: []
    }
    scope.chatIds.push(chatId)
    scopes.set(key, scope)
  }
  return [...scopes.values()]
}

export async function observePRReviewPosts(
  prKey: string,
  watch: PRReviewWatch | undefined,
  settled: boolean,
  timing: { now: number; since: number },
  deps: Pick<PRWatchServiceDeps, 'database' | 'logger' | 'chatWorkspace'>,
  isActive: () => boolean,
  owe: (chatIds: string[]) => void
): Promise<boolean> {
  const pr = parsePRKey(prKey)
  if (
    !pr ||
    !watch ||
    (!settled &&
      watch.lastReviewReadAt !== undefined &&
      timing.now - watch.lastReviewReadAt < PR_REVIEW_READ_INTERVAL_MS)
  ) {
    return true
  }
  watch.lastReviewReadAt = timing.now
  const { database, logger } = deps
  try {
    const scopes = await reviewOwnerScopes(prKey, pr.number, timing.since, deps)
    const results = await Promise.allSettled(
      scopes.map(({ candidate, chatIds }) =>
        fetchPRReviewObservations(candidate, pr, async (posts) => {
          if (posts.length > 0 && isActive()) {
            owe(await database.write({ kind: 'review-posts', prKey, posts, chatIds }))
          }
        })
      )
    )
    for (const result of results) {
      if (result.status === 'rejected') {
        logger.warn('reading PR review posts failed', {
          scope: 'pr-watch',
          prKey,
          error: result.reason
        })
      }
    }
    return results.every((result) => result.status === 'fulfilled')
  } catch (error) {
    logger.warn('reading PR review posts failed', { scope: 'pr-watch', prKey, error })
    return false
  }
}
