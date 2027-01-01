import type { PRComment } from '#shared/github/comments/comment-types'
import type { GitLabProjectRef } from '#shared/gitlab/gitlab-types'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { PRCommentGroup } from '#shared/source-control/review-comments/pr-comment-groups'
import { isResolvablePRCommentGroup } from '#shared/source-control/review-comments/pr-comments-resolution-prompt'

type PRCommentAiLaunchAckCounts = {
  resolved: number
  skipped: number
  failed: number
}

/** Only inline review-thread comments support nested replies; conversation comments and review summaries do not. */
export function canPostPRReviewThreadReply(
  comment: Pick<PRComment, 'id' | 'threadId' | 'path' | 'url'>
): boolean {
  if (!Number.isSafeInteger(comment.id) || comment.id <= 0) {
    return false
  }
  // Review-summary anchors name review IDs, not comment IDs; nested replies would 404.
  if (typeof comment.url === 'string' && comment.url.includes('#pullrequestreview-')) {
    return false
  }
  // threadId/path identify review comments even without complete metadata; discussion_r is their REST anchor.
  if (Boolean(comment.threadId) || Boolean(comment.path)) {
    return true
  }
  return typeof comment.url === 'string' && comment.url.includes('#discussion_r')
}

/** Restore parent metadata omitted by REST so the sidebar immediately groups replies under their thread. */
export function attachPRReviewReplyParent(
  reply: PRComment,
  parent: Pick<
    PRComment,
    'threadId' | 'path' | 'side' | 'line' | 'isResolved' | 'isOutdated' | 'startLine'
  >
): PRComment {
  return {
    ...reply,
    threadId: reply.threadId ?? parent.threadId,
    path: reply.path ?? parent.path,
    side: reply.side ?? parent.side,
    line: reply.line ?? parent.line,
    startLine: reply.startLine ?? parent.startLine,
    isResolved: reply.isResolved ?? parent.isResolved,
    isOutdated: reply.isOutdated ?? parent.isOutdated
  }
}

export function resolvePRReviewReplyTarget(
  comments: readonly PRComment[],
  comment: PRComment
): PRComment {
  if (!comment.threadId || !canPostPRReviewThreadReply(comment)) {
    return comment
  }
  // GitHub REST requires the thread root, which the audience filter may have hidden.
  return comments.find((candidate) => candidate.threadId === comment.threadId) ?? comment
}

/** Recover missing thread IDs for path-only reply targets from the live comment list. */
export function resolvePRReviewReplyThreadId(args: {
  parent: Pick<PRComment, 'id' | 'threadId' | 'path' | 'line'>
  existingComments: readonly PRComment[]
}): string | undefined {
  if (args.parent.threadId) {
    return args.parent.threadId
  }
  const byId = args.existingComments.find(
    (comment) => comment.id === args.parent.id && Boolean(comment.threadId)
  )
  if (byId?.threadId) {
    return byId.threadId
  }
  if (!args.parent.path) {
    return undefined
  }
  const siblingThreadIds = new Set(
    args.existingComments.flatMap((comment) =>
      comment.threadId &&
      comment.path === args.parent.path &&
      (args.parent.line == null || comment.line === args.parent.line)
        ? [comment.threadId]
        : []
    )
  )
  // Why: several threads on one file give no reliable parent; a wrong threadId misfiles the reply.
  return siblingThreadIds.size === 1 ? [...siblingThreadIds][0] : undefined
}

/** Ignore trailing headSha churn so slow agent launches do not abort post-launch resolves after head changes. */
export function checksPanelReviewStableKey(asyncResultKey: string): string {
  const parts = asyncResultKey.split('::')
  if (parts.length <= 1) {
    return asyncResultKey
  }
  return parts.slice(0, -1).join('::')
}

/** Match the shared host client's four-request cap; bulk gh calls are slow over SSH. */
const PR_COMMENT_ACK_MAX_CONCURRENCY = 4

async function mapWithBoundedConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length })
  let next = 0
  const workers = Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, async () => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await run(items[index]!)
    }
  })
  await Promise.all(workers)
  return results
}

/** Resolve launch-snapshotted closable threads once; never post on the host. Others count as skipped. */
export async function acknowledgePRCommentsAfterAiLaunch(args: {
  groups: readonly PRCommentGroup[]
  /** Always called against the threadId snapshotted at launch. */
  resolveThread: (threadId: string) => Promise<boolean>
}): Promise<PRCommentAiLaunchAckCounts> {
  const outcomes = await mapWithBoundedConcurrency(
    args.groups,
    PR_COMMENT_ACK_MAX_CONCURRENCY,
    async (group) => {
      if (!isResolvablePRCommentGroup(group)) {
        return 'skipped' as const
      }
      return (await args.resolveThread(group.threadId))
        ? ('resolved' as const)
        : ('failed' as const)
    }
  )
  const counts: PRCommentAiLaunchAckCounts = { resolved: 0, skipped: 0, failed: 0 }
  for (const outcome of outcomes) {
    counts[outcome] += 1
  }
  return counts
}

/** Pin resolve targets at queue time; prRepo stays optional so degraded PR cache entries can still resolve threads. */
export type PendingPRCommentAiAckGithubResolveTarget = {
  ownerHostId?: string
  repoPath: string
  repoId: string
  prNumber: number
  prRepo?: NonNullable<PRInfo['prRepo']>
}

/** Snapshotted at queue time so the post-launch ack does not depend on live React state. */
export type PendingPRCommentAiAckGitlabTarget = {
  repoPath: string
  repoId: string
  iid: number
  /** The MR's credential host, pinned at launch; repo ids can repeat across hosts. */
  ownerHostId: string
  /** The project the MR was read from, pinned at launch. */
  projectRef?: GitLabProjectRef
}

/** What a queued comment-resolution launch must still ack once its prompt is delivered. */
export type PendingPRCommentAiAck = {
  reviewContextKey: string
  provider: HostedReviewInfo['provider']
  selectedGroups: PRCommentGroup[]
  githubResolveTarget?: PendingPRCommentAiAckGithubResolveTarget
  gitlabTarget?: PendingPRCommentAiAckGitlabTarget
}

/** Durable pending ack payload so dialog close / re-renders cannot drop it before launch. */
let pendingAiCommentAck: PendingPRCommentAiAck | null = null

/** This slot holds unclaimed queues only; accepted launches take ownership, while reopened composers may replace and log queued payloads. */
export function setPendingPRCommentAiAck(payload: PendingPRCommentAiAck): void {
  if (pendingAiCommentAck && pendingAiCommentAck !== payload) {
    console.warn(
      'Replacing an unclaimed PR comment ack payload',
      pendingAiCommentAck.reviewContextKey,
      '->',
      payload.reviewContextKey
    )
  }
  pendingAiCommentAck = payload
}

export function takePendingPRCommentAiAck(
  expected?: PendingPRCommentAiAck
): PendingPRCommentAiAck | null {
  if (expected && pendingAiCommentAck !== expected) {
    return null
  }
  const payload = pendingAiCommentAck
  pendingAiCommentAck = null
  return payload
}

export function clearPendingPRCommentAiAck(expected?: PendingPRCommentAiAck): void {
  if (!expected || pendingAiCommentAck === expected) {
    pendingAiCommentAck = null
  }
}
