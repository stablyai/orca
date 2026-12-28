import { githubBodyImageUrls, removeFailedGitHubBodyHtml } from '../../attachments/body-image-urls'
import type { Nodes } from 'mdast'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { PRComment } from '../../../../shared/github/comments/comment-types'
import { mapGraphQLReactionGroups } from '../../comments/comment-reactions'
import { hiddenCommentFields } from '../../comments/hidden-comment-fields'
import {
  tailDiffHunk,
  tailOriginalDiffHunk
} from '../../../../shared/github/comments/pr-comment-diff-hunk'
import { restReviewCommentLocation } from './rest-review-comment-location'
import { reviewRangeStart } from './review-range-start'
import { viewerAuthorship } from '../../../source-control/comment-viewer-authorship'
import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'

const commentSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    databaseId: z.number().nullable(),
    author: z
      .object({ __typename: z.string().optional(), login: z.string(), avatarUrl: z.string() })
      .nullable(),
    body: z.string().nullish(),
    bodyHTML: z.unknown().optional(),
    createdAt: z.string(),
    submittedAt: z.string().nullish(),
    url: z.string(),
    viewerDidAuthor: z.boolean().nullish().catch(undefined),
    isMinimized: z.boolean().nullish().catch(undefined),
    minimizedReason: z.string().nullish().catch(undefined),
    reactionGroups: z
      .array(
        z.object({
          content: z.string().nullish(),
          viewerHasReacted: z.boolean().nullish(),
          reactors: z.object({ totalCount: z.number().nullish() }).nullish()
        })
      )
      .nullish()
  })
)
const pageInfo = lazyZodSchema(() =>
  z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }).optional()
)
const commentConnection = lazyZodSchema(() =>
  z.object({ nodes: z.array(commentSchema.nullable()), pageInfo })
)
const threadSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    isResolved: z.boolean(),
    isOutdated: z.boolean().nullish().catch(undefined),
    subjectType: z.string().nullish().catch(undefined),
    line: z.number().nullable(),
    startLine: z.number().nullable(),
    originalLine: z.number().nullable(),
    originalStartLine: z.number().nullable(),
    diffSide: z.string().nullish().catch(undefined),
    startDiffSide: z.string().nullish().catch(undefined),
    rootHunk: z
      .object({ nodes: z.array(z.object({ diffHunk: z.string().nullish() }).nullable()) })
      .nullish()
      .catch(undefined),
    comments: z.object({
      nodes: z.array(commentSchema.extend({ path: z.string() }).nullable()),
      pageInfo
    })
  })
)
const threadConnection = lazyZodSchema(() =>
  z.object({ nodes: z.array(threadSchema.nullable()), pageInfo })
)
export type PRConversationSources = {
  comments?: z.infer<typeof commentConnection>
  reviews?: z.infer<typeof commentConnection>
  reviewThreads?: z.infer<typeof threadConnection>
  reviewThreadsRead: boolean
}
export type PRReviewThread = z.infer<typeof threadSchema>
const envelopeSchema = lazyZodSchema(() =>
  z.object({
    data: z
      .object({
        repository: z
          .object({
            pullRequest: z
              .object({
                comments: z.unknown().optional(),
                reviews: z.unknown().optional(),
                reviewThreads: z.unknown().optional()
              })
              .nullish()
          })
          .nullish()
      })
      .nullish(),
    errors: z
      .array(z.object({ path: z.array(z.union([z.string(), z.number()])).optional() }))
      .optional()
  })
)

function hasDatabaseId<T extends { databaseId: number | null }>(
  comment: T | null
): comment is T & { databaseId: number } {
  return typeof comment?.databaseId === 'number'
}

async function mapGraphQLComment(
  comment: z.infer<typeof commentSchema> & { databaseId: number }
): Promise<PRComment> {
  const mapped: PRComment = {
    id: comment.databaseId,
    author: comment.author?.login ?? 'ghost',
    authorAvatarUrl: comment.author?.avatarUrl ?? '',
    body: comment.body ?? '',
    bodyImageUrls: await githubBodyImageUrls(comment.body, comment.bodyHTML),
    createdAt: comment.submittedAt ?? comment.createdAt,
    url: comment.url,
    isBot: comment.author?.__typename === 'Bot',
    ...(comment.viewerDidAuthor === true ? { viewerDidAuthor: true } : {}),
    ...hiddenCommentFields(comment),
    reactionSubjectId: comment.id,
    reactions: mapGraphQLReactionGroups(comment.reactionGroups)
  }
  return mapped
}

type ReviewMarkdownParser = { parse(value: string): { children: Nodes[] } }

const loadReviewMarkdownParser = memoizeSuccessfulLoad((): Promise<ReviewMarkdownParser> =>
  Promise.all([import('unified'), import('remark-parse')]).then(
    ([{ unified }, { default: remarkParse }]) => unified().use(remarkParse)
  )
)

async function hasVisibleReviewBody(body: string | null | undefined): Promise<boolean> {
  if (!body?.trim()) {
    return false
  }
  if (!body.includes('<!--')) {
    return true
  }
  const hasVisibleNode = (node: Nodes): boolean => {
    if ('children' in node) {
      return node.children.some(hasVisibleNode)
    }
    if (node.type === 'html') {
      return Boolean(node.value.replace(/<!--[\s\S]*?-->/g, '').trim())
    }
    return node.type !== 'text' || Boolean(node.value.trim())
  }
  const reviewMarkdown = await loadReviewMarkdownParser()
  return reviewMarkdown.parse(body).children.some(hasVisibleNode)
}

export function parsePRConversationSources(
  stdout: string,
  strictSource?: string
): PRConversationSources {
  const envelope = envelopeSchema.parse(JSON.parse(stdout))
  const errors = removeFailedGitHubBodyHtml(envelope.data, envelope.errors)
  const pr = envelope.data?.repository?.pullRequest
  const failed = (source: string): boolean =>
    Boolean(
      errors?.some(
        (error) =>
          !error.path?.length || !error.path.includes('pullRequest') || error.path[2] === source
      )
    )
  if (strictSource && failed(strictSource)) {
    throw new Error('Incomplete GitHub conversation source')
  }
  const comments = commentConnection.safeParse(pr?.comments)
  const reviews = commentConnection.safeParse(pr?.reviews)
  const threads = threadConnection.safeParse(pr?.reviewThreads)
  return {
    ...(comments.success && !failed('comments') ? { comments: comments.data } : {}),
    ...(reviews.success && !failed('reviews') ? { reviews: reviews.data } : {}),
    // Threads that did arrive are kept, since REST does not say whether they are resolved.
    ...(threads.success ? { reviewThreads: threads.data } : {}),
    reviewThreadsRead: threads.success && !failed('reviewThreads')
  }
}

export function parsePRReviewThreadResponse(stdout: string): PRReviewThread {
  const envelope = z
    .object({ data: z.object({ node: z.unknown() }), errors: envelopeSchema.shape.errors })
    .parse(JSON.parse(stdout))
  const errors = removeFailedGitHubBodyHtml(envelope.data, envelope.errors)
  if (errors?.length) {
    throw new Error('Incomplete GitHub review thread replies')
  }
  return threadSchema.parse(envelope.data.node)
}

export async function mapPRConversationSources(sources: PRConversationSources): Promise<{
  issueComments?: PRComment[]
  reviewSummaries?: PRComment[]
  reviewComments: PRComment[]
  threadsRead?: boolean
}> {
  const { comments, reviews, reviewThreads: threads, reviewThreadsRead: threadsRead } = sources
  const issueComments = comments
    ? await Promise.all(comments.nodes.filter(hasDatabaseId).map(mapGraphQLComment))
    : undefined
  let reviewSummaries: PRComment[] | undefined
  if (reviews) {
    reviewSummaries = []
    for (const c of reviews.nodes.filter(hasDatabaseId)) {
      if (await hasVisibleReviewBody(c.body)) {
        reviewSummaries.push(await mapGraphQLComment(c))
      }
    }
  }
  const reviewComments: PRComment[] = []
  if (threads) {
    for (const thread of threads.nodes.filter((node) => node !== null)) {
      // GitHub reports line 1 for a comment on the whole file.
      const onWholeFile = thread.subjectType === 'FILE'
      const rangeStart = reviewRangeStart({
        ...thread,
        side: thread.diffSide,
        startSide: thread.startDiffSide,
        diffHunk: thread.rootHunk?.nodes[0]?.diffHunk
      })
      for (const c of thread.comments.nodes.filter(hasDatabaseId)) {
        reviewComments.push(
          Object.assign(await mapGraphQLComment(c), {
            ...(c === thread.comments.nodes[0] ? rootDiffHunk(thread) : {}),
            path: c.path,
            threadId: thread.id,
            isResolved: thread.isResolved,
            isOutdated: onWholeFile ? thread.isOutdated === true : thread.line == null,
            side: thread.diffSide === 'LEFT' ? 'LEFT' : 'RIGHT',
            line: onWholeFile ? undefined : (thread.line ?? thread.originalLine ?? undefined),
            ...rangeStart
          })
        )
      }
    }
  }
  return { issueComments, reviewSummaries, reviewComments, threadsRead }
}

function rootDiffHunk(thread: PRReviewThread): Pick<PRComment, 'diffHunk' | 'originalDiffHunk'> {
  const hunk = thread.rootHunk?.nodes[0]?.diffHunk
  if (thread.diffSide !== 'LEFT') {
    const diffHunk = tailDiffHunk(hunk)
    return diffHunk ? { diffHunk } : {}
  }

  const { line, startLine, originalLine, originalStartLine, startDiffSide } = thread
  // GitHub can repeat the current line on a single deletion while leaving its original start unset.
  const repeatedStart = startLine === line && originalStartLine === null && startDiffSide === null
  const matchesOriginal =
    line === originalLine && (startLine === originalStartLine || repeatedStart)
  const outdated = line === null && startLine === null
  const startsOnLeft =
    startDiffSide === 'LEFT' || (startDiffSide == null && originalStartLine === null)
  if (originalLine === null || (!matchesOriginal && !outdated) || !startsOnLeft) {
    return {}
  }
  const originalDiffHunk = tailOriginalDiffHunk(
    hunk,
    originalLine,
    originalStartLine ?? originalLine
  )
  return originalDiffHunk ? { originalDiffHunk } : {}
}

const restCommentSchema = lazyZodSchema(() =>
  z.looseObject({
    id: z.number(),
    user: z
      .object({ login: z.string(), avatar_url: z.string(), type: z.string().optional() })
      .nullable(),
    body: z.string().nullish(),
    body_html: z.unknown().optional(),
    created_at: z.string().optional(),
    submitted_at: z.string().nullish(),
    html_url: z.string()
  })
)

export async function parseRestPRCommentPage(
  stdout: string,
  reviews: boolean,
  viewerLogin: string | null
): Promise<{ comments: PRComment[]; rawIds: number[]; hasMore: boolean }> {
  const rows = z.array(restCommentSchema).parse(JSON.parse(stdout))
  const comments: PRComment[] = []
  for (const c of rows) {
    if (reviews && !(await hasVisibleReviewBody(c.body))) {
      continue
    }
    comments.push({
      id: c.id,
      author: c.user?.login ?? 'ghost',
      authorAvatarUrl: c.user?.avatar_url ?? '',
      body: c.body ?? '',
      bodyImageUrls: await githubBodyImageUrls(c.body, c.body_html),
      createdAt: (reviews ? c.submitted_at : c.created_at) ?? '',
      url: c.html_url,
      isBot: c.user?.type === 'Bot',
      ...restReviewCommentLocation(c),
      ...viewerAuthorship(c.user?.login, viewerLogin)
    })
  }
  return { comments, rawIds: rows.map((row) => row.id), hasMore: rows.length >= 100 }
}
