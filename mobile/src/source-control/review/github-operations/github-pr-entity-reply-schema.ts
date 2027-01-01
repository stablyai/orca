import { normalizePRCheckHeadSha } from '#shared/github/checks/pr-check-head'
import * as z from 'zod'
import { openEnum, salvagedOptional, salvagingArray } from '#shared/validation/zod-salvage'
import type { GitHubReaction, PRComment } from '#shared/github/comments/comment-types'
import type {
  GitHubAssignableUser,
  GitHubPRFile,
  GitHubPRMergeMethodSettings,
  GitHubPRReviewSummary,
  ProviderCheckSummary
} from '#shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { PRCheckDetail } from '#shared/github/checks/check-types'

// Require entity identity, salvage malformed list members, and default other fields for unguarded renderers.

export const PR_STATE = ['open', 'closed', 'merged', 'draft'] as const
export const CHECK_STATUS = ['pending', 'success', 'failure', 'neutral'] as const
export const MERGEABLE_STATE = ['MERGEABLE', 'CONFLICTING', 'UNKNOWN'] as const
export const REVIEW_DECISION = ['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'] as const
const CHECK_RUN_STATUS = ['queued', 'in_progress', 'completed'] as const
// Keep action_required: dropping it would turn a pending approval gate into a neutral check.
const CHECK_RUN_CONCLUSION = [
  'success',
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'neutral',
  'skipped',
  'pending'
] as const
const MERGE_METHOD = ['merge', 'squash', 'rebase'] as const
const CHECK_SUMMARY_STATE = ['success', 'failure', 'pending', 'neutral', 'none'] as const
const REACTION_CONTENT = [
  '+1',
  '-1',
  'laugh',
  'confused',
  'heart',
  'hooray',
  'rocket',
  'eyes'
] as const

export function prText(name: string) {
  return salvagedOptional(name, z.string())
}

export function prCount(name: string) {
  return salvagedOptional(name, z.number().finite())
}

export function prFlag(name: string) {
  return salvagedOptional(name, z.boolean())
}

// Preserve explicit null: the sidebar distinguishes it from an absent flag.
export function prNullableFlag(name: string) {
  return salvagedOptional(name, z.boolean().nullable())
}

export function prNullableText(name: string) {
  return salvagedOptional(name, z.string().nullable())
}

export function prStringList(name: string) {
  return salvagedOptional(name, salvagingArray(z.string()))
}

const assignableUserSchema = z
  .looseObject({
    login: z.string(),
    name: prText('name'),
    avatarUrl: prText('avatarUrl')
  })
  .transform((user): GitHubAssignableUser => ({
    login: user.login,
    name: user.name ?? null,
    avatarUrl: user.avatarUrl ?? ''
  }))

export function prUserList(name: string) {
  return salvagedOptional(name, salvagingArray(assignableUserSchema))
}

export const assignableUsersSchema = salvagingArray(assignableUserSchema)

// Accept desktop’s top-level login and raw gh’s author.login so neither host shape loses reviewers.
const reviewSummarySchema = z
  .looseObject({
    login: prText('login'),
    state: prText('state'),
    avatarUrl: prText('avatarUrl'),
    author: salvagedOptional(
      'author',
      z.looseObject({
        login: prText('login'),
        avatarUrl: prText('avatarUrl'),
        avatar_url: prText('avatar_url')
      })
    )
  })
  .transform((review, ctx): GitHubPRReviewSummary => {
    const login = review.login ?? review.author?.login
    if (login === undefined) {
      ctx.addIssue({ code: 'custom', message: 'review has no login', input: review })
      return z.NEVER
    }
    return {
      login,
      state: review.state ?? null,
      avatarUrl: review.avatarUrl ?? review.author?.avatarUrl ?? review.author?.avatar_url ?? null
    }
  })

export function prReviewList(name: string) {
  return salvagedOptional(name, salvagingArray(reviewSummarySchema))
}

// Require nonempty fork identity and preserve host so GHES actions cannot fall back to github.com.
const repoIdentitySchema = z
  .looseObject({ owner: z.string().min(1), repo: z.string().min(1), host: prText('host') })
  .transform((identity): GitHubRepositoryIdentity => ({
    owner: identity.owner,
    repo: identity.repo,
    ...(identity.host ? { host: identity.host } : {})
  }))

export function prRepoIdentity(name: string) {
  return salvagedOptional(name, repoIdentitySchema)
}

const mergeMethodSettingsSchema = z
  .looseObject({
    defaultMethod: z.enum(MERGE_METHOD),
    allowedMethods: z.looseObject({
      merge: prFlag('merge'),
      squash: prFlag('squash'),
      rebase: prFlag('rebase')
    })
  })
  .transform((settings): GitHubPRMergeMethodSettings => ({
    defaultMethod: settings.defaultMethod,
    allowedMethods: {
      merge: settings.allowedMethods.merge ?? false,
      squash: settings.allowedMethods.squash ?? false,
      rebase: settings.allowedMethods.rebase ?? false
    }
  }))

export function prMergeMethodSettings(name: string) {
  return salvagedOptional(name, mergeMethodSettingsSchema)
}

const checkSummarySchema = z
  .looseObject({
    state: z.enum(CHECK_SUMMARY_STATE),
    total: prCount('total'),
    passed: prCount('passed'),
    failed: prCount('failed'),
    pending: prCount('pending'),
    neutral: prCount('neutral'),
    cancelled: salvagedOptional('cancelled', z.number().int().nonnegative()),
    actionRequired: salvagedOptional('actionRequired', z.number().int().nonnegative()),
    scope: z.literal('pipeline').optional()
  })
  .transform((summary): ProviderCheckSummary => ({
    state: summary.state,
    total: summary.total ?? 0,
    passed: summary.passed ?? 0,
    failed: summary.failed ?? 0,
    pending: summary.pending ?? 0,
    neutral: summary.neutral ?? 0,
    ...(summary.cancelled !== undefined &&
    [summary.total, summary.passed, summary.failed, summary.pending, summary.neutral].every(
      (count) => count !== undefined
    )
      ? { cancelled: summary.cancelled }
      : {}),
    ...(summary.actionRequired !== undefined && summary.actionRequired <= (summary.pending ?? 0)
      ? { actionRequired: summary.actionRequired }
      : {}),
    ...(summary.scope ? { scope: summary.scope } : {})
  }))

export function prCheckSummary(name: string) {
  return salvagedOptional(name, checkSummarySchema)
}

const reactionSchema = z
  .looseObject({ content: z.enum(REACTION_CONTENT), count: z.number().finite() })
  .transform((reaction): GitHubReaction => ({ content: reaction.content, count: reaction.count }))

/** Where a private picture can be read for a while, by the address in the text. */
export function signedImageUrls(name: string) {
  return salvagedOptional(name, z.record(z.string(), z.string()))
}

const prCommentSchema = z
  .looseObject({
    id: z.number().finite(),
    author: prText('author'),
    authorAvatarUrl: prText('authorAvatarUrl'),
    body: prText('body'),
    bodyImageUrls: signedImageUrls('bodyImageUrls'),
    createdAt: prText('createdAt'),
    url: prText('url'),
    reactions: salvagedOptional('reactions', salvagingArray(reactionSchema)),
    path: prText('path'),
    threadId: prText('threadId'),
    isResolved: prFlag('isResolved'),
    hiddenReason: prText('hiddenReason'),
    isOutdated: prFlag('isOutdated'),
    side: salvagedOptional('side', z.enum(['LEFT', 'RIGHT'])),
    line: prCount('line'),
    startLine: prCount('startLine'),
    diffHunk: prText('diffHunk'),
    removedLinesBeforeStart: prCount('removedLinesBeforeStart'),
    originalDiffHunk: prText('originalDiffHunk'),
    isBot: prFlag('isBot')
  })
  .transform((comment): PRComment => ({
    id: comment.id,
    author: comment.author ?? '',
    authorAvatarUrl: comment.authorAvatarUrl ?? '',
    body: comment.body ?? '',
    ...(comment.bodyImageUrls ? { bodyImageUrls: comment.bodyImageUrls } : {}),
    createdAt: comment.createdAt ?? '',
    url: comment.url ?? '',
    reactions: comment.reactions?.length ? comment.reactions : undefined,
    path: comment.path,
    threadId: comment.threadId,
    isResolved: comment.isResolved,
    isOutdated: comment.isOutdated,
    line: comment.line,
    startLine: comment.startLine,
    // Newer hosts only; absent keeps the comment's shape unchanged for older ones.
    ...(comment.diffHunk ? { diffHunk: comment.diffHunk } : {}),
    ...(comment.removedLinesBeforeStart
      ? { removedLinesBeforeStart: comment.removedLinesBeforeStart }
      : {}),
    ...(comment.originalDiffHunk ? { originalDiffHunk: comment.originalDiffHunk } : {}),
    ...(comment.side ? { side: comment.side } : {}),
    ...(comment.hiddenReason ? { hiddenReason: comment.hiddenReason } : {}),
    isBot: comment.isBot
  }))

// Preserve upstream order because timeline thread grouping depends on it.
export const prCommentsSchema = salvagingArray(prCommentSchema)

export function prCommentList(name: string) {
  return salvagedOptional(name, prCommentsSchema)
}

const checkDetailSchema = z
  .looseObject({
    name: z.string(),
    status: z.enum(CHECK_RUN_STATUS),
    conclusion: salvagedOptional('conclusion', z.enum(CHECK_RUN_CONCLUSION)),
    url: prText('url'),
    checkRunId: prCount('checkRunId'),
    workflowRunId: prCount('workflowRunId'),
    observedHeadSha: z.unknown().optional().transform(normalizePRCheckHeadSha)
  })
  .transform((check): PRCheckDetail => ({
    name: check.name,
    status: check.status,
    conclusion: check.conclusion ?? null,
    url: check.url ?? null,
    checkRunId: check.checkRunId,
    workflowRunId: check.workflowRunId,
    observedHeadSha: check.observedHeadSha
  }))

export const prChecksSchema = salvagingArray(checkDetailSchema)

export function prCheckList(name: string) {
  return salvagedOptional(name, prChecksSchema)
}

const PR_FILE_STATUS = [
  'added',
  'modified',
  'removed',
  'renamed',
  'copied',
  'changed',
  'unchanged'
] as const

// The diff screen reads viewed state and commentable lines per path; a malformed file drops alone.
export const prFileSchema = z
  .looseObject({
    path: z.string().min(1),
    oldPath: salvagedOptional('oldPath', z.string()),
    status: openEnum(PR_FILE_STATUS, 'modified').catch('modified'),
    additions: z.number().catch(0),
    deletions: z.number().catch(0),
    isBinary: z.boolean().catch(false),
    reviewCommentLineNumbers: salvagedOptional(
      'reviewCommentLineNumbers',
      z.array(z.number().int().positive())
    ),
    viewerViewedState: openEnum(['VIEWED', 'UNVIEWED', 'DISMISSED'] as const, undefined)
      .optional()
      .catch(undefined)
  })
  .transform((file): GitHubPRFile => ({
    path: file.path,
    ...(file.oldPath ? { oldPath: file.oldPath } : {}),
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    isBinary: file.isBinary,
    ...(file.reviewCommentLineNumbers
      ? { reviewCommentLineNumbers: file.reviewCommentLineNumbers }
      : {}),
    ...(file.viewerViewedState ? { viewerViewedState: file.viewerViewedState } : {})
  }))
