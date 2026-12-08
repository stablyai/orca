import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import { OptionalGhAccountExpectation } from '../../../shared/rpc-contract/github/github-repo-target-params'
import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../shared/github/repositories/repository-identity'
import type { TaskSourceContext } from '../../../shared/work-items/task-source-context'
import {
  addPRReviewComment,
  addPRReviewCommentReply
} from '../../github/client/create/add-pr-review-comment'
import { submitPRReview } from '../../github/client/create/submit-pr-review'
import { codeHostFailure } from '../../../shared/source-control/code-host-failure-copy'
import {
  GITHUB_PR_REVIEW_EVENTS,
  getPRReviewSubmitProblem,
  type GitHubPRReviewDraftComment,
  type GitHubPRReviewEvent
} from '../../../shared/github/comments/comment-types'
import { setPRFileViewed } from '../../github/client/update/pr-file-viewed'
import type { Store } from '../../persistence/loading-store/store'
import {
  assertRegisteredGitHubRepo,
  getGitHubLocalGitOptionArgs,
  getGitHubRepoConnectionId
} from './github-repo-routing'
import { broadcastGitHubWorkItemMutation } from './github-work-item-mutation-events'

export function registerGitHubPRReviewHandlers(
  store: Store,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(
    'gh:setPRFileViewed',
    async (
      event,
      args: {
        repoPath: string
        repoId?: string
        prNumber: number
        prRepo?: GitHubOwnerRepo | null
        pullRequestId: string
        path: string
        viewed: boolean
        expectedGhAccount?: GhAccountBinding | null
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      if (
        typeof args.prNumber !== 'number' ||
        !Number.isInteger(args.prNumber) ||
        args.prNumber < 1
      ) {
        return false
      }
      if (!args.pullRequestId?.trim() || !args.path?.trim()) {
        return false
      }
      const expectedGhAccount = OptionalGhAccountExpectation.parse(args.expectedGhAccount)
      const ok = await setPRFileViewed({
        repoPath: repo.path,
        connectionId: getGitHubRepoConnectionId(repo),
        localGitOptions: getGitHubLocalGitOptionArgs(store, repo)[0],
        prRepo: args.prRepo ?? null,
        pullRequestId: args.pullRequestId.trim(),
        path: args.path,
        viewed: Boolean(args.viewed),
        ...(expectedGhAccount !== undefined ? { expectedGhAccount } : {})
      })
      if (ok) {
        broadcastGitHubWorkItemMutation(
          { repoPath: repo.path, repoId: repo.id, type: 'pr', number: args.prNumber },
          event.sender.id
        )
      }
      return ok
    }
  )

  ipc.handle(
    'gh:addPRReviewCommentReply',
    async (
      event,
      args: {
        repoPath: string
        repoId?: string
        sourceContext?: TaskSourceContext | null
        prNumber: number
        commentId: number
        body: string
        threadId?: string
        path?: string
        line?: number
        prRepo?: GitHubOwnerRepo | null
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      if (
        typeof args.prNumber !== 'number' ||
        !Number.isInteger(args.prNumber) ||
        args.prNumber < 1
      ) {
        return { ok: false, error: 'Invalid PR number' }
      }
      if (
        typeof args.commentId !== 'number' ||
        !Number.isInteger(args.commentId) ||
        args.commentId < 1
      ) {
        return { ok: false, error: 'Invalid comment ID' }
      }
      if (!args.body?.trim()) {
        return { ok: false, error: 'Comment body required' }
      }
      const result = await addPRReviewCommentReply(
        repo.path,
        args.prNumber,
        args.commentId,
        args.body.trim(),
        args.threadId,
        args.path,
        args.line,
        getGitHubRepoConnectionId(repo),
        args.prRepo ?? null,
        ...getGitHubLocalGitOptionArgs(store, repo)
      )
      if (result.ok) {
        broadcastGitHubWorkItemMutation(
          { repoPath: repo.path, repoId: repo.id, type: 'pr', number: args.prNumber },
          event.sender.id
        )
      }
      return result
    }
  )

  ipc.handle(
    'gh:addPRReviewComment',
    async (
      event,
      args: {
        repoPath: string
        prNumber: number
        prRepo?: GitHubOwnerRepo | null
        commitId: string
        path: string
        line: number
        startLine?: number
        body: string
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      if (
        typeof args.prNumber !== 'number' ||
        !Number.isInteger(args.prNumber) ||
        args.prNumber < 1
      ) {
        return { ok: false, error: 'Invalid PR number' }
      }
      if (typeof args.line !== 'number' || !Number.isInteger(args.line) || args.line < 1) {
        return { ok: false, error: 'Invalid line number' }
      }
      if (
        args.startLine !== undefined &&
        (typeof args.startLine !== 'number' ||
          !Number.isInteger(args.startLine) ||
          args.startLine < 1 ||
          args.startLine > args.line)
      ) {
        return { ok: false, error: 'Invalid start line' }
      }
      if (!args.commitId?.trim()) {
        return { ok: false, error: 'Missing PR head SHA' }
      }
      if (!args.path?.trim()) {
        return { ok: false, error: 'File path required' }
      }
      if (!args.body?.trim()) {
        return { ok: false, error: 'Comment body required' }
      }
      const result = await addPRReviewComment({
        repoPath: repo.path,
        prRepo: args.prRepo ?? null,
        prNumber: args.prNumber,
        commitId: args.commitId.trim(),
        path: args.path,
        line: args.line,
        startLine: args.startLine,
        body: args.body.trim(),
        connectionId: getGitHubRepoConnectionId(repo),
        localGitOptions: getGitHubLocalGitOptionArgs(store, repo)[0]
      })
      if (result.ok) {
        broadcastGitHubWorkItemMutation(
          { repoPath: repo.path, repoId: repo.id, type: 'pr', number: args.prNumber },
          event.sender.id
        )
      }
      return result
    }
  )

  ipc.handle(
    'gh:submitPRReview',
    async (
      event,
      args: {
        repoPath: string
        prNumber: number
        prRepo?: GitHubOwnerRepo | null
        commitId: string
        event: GitHubPRReviewEvent
        body?: string
        comments?: GitHubPRReviewDraftComment[]
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      if (
        typeof args.prNumber !== 'number' ||
        !Number.isInteger(args.prNumber) ||
        args.prNumber < 1
      ) {
        return { ok: false, error: 'Invalid PR number' }
      }
      if (!GITHUB_PR_REVIEW_EVENTS.includes(args.event)) {
        return { ok: false, error: 'Invalid review event' }
      }
      if (typeof args.commitId !== 'string' || !args.commitId.trim()) {
        return { ok: false, error: 'Missing PR head SHA' }
      }
      const comments = Array.isArray(args.comments) ? args.comments : []
      if (!comments.every(isValidReviewDraftComment)) {
        return { ok: false, error: 'Invalid review comment' }
      }
      const body = typeof args.body === 'string' ? args.body : ''
      const problem = getPRReviewSubmitProblem({
        event: args.event,
        body,
        commentCount: comments.length
      })
      if (problem) {
        return codeHostFailure(REVIEW_PROBLEM_CODES[problem])
      }
      const result = await submitPRReview({
        repoPath: repo.path,
        prRepo: args.prRepo ?? null,
        prNumber: args.prNumber,
        commitId: args.commitId.trim(),
        event: args.event,
        body,
        comments: comments.map((comment) => ({
          path: comment.path,
          line: comment.line,
          ...(comment.startLine !== undefined ? { startLine: comment.startLine } : {}),
          body: comment.body.trim()
        })),
        connectionId: getGitHubRepoConnectionId(repo),
        localGitOptions: getGitHubLocalGitOptionArgs(store, repo)[0]
      })
      if (result.ok) {
        broadcastGitHubWorkItemMutation(
          { repoPath: repo.path, repoId: repo.id, type: 'pr', number: args.prNumber },
          event.sender.id
        )
      }
      return result
    }
  )
}

const REVIEW_PROBLEM_CODES = {
  bodyRequired: 'github.reviewBodyRequired',
  emptyReview: 'github.reviewEmpty',
  tooManyComments: 'github.reviewTooManyComments'
} as const

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function isValidReviewDraftComment(value: unknown): value is GitHubPRReviewDraftComment {
  if (
    !value ||
    typeof value !== 'object' ||
    !('path' in value) ||
    !('body' in value) ||
    !('line' in value)
  ) {
    return false
  }
  const startLine = 'startLine' in value ? value.startLine : undefined
  return (
    typeof value.path === 'string' &&
    value.path.trim().length > 0 &&
    typeof value.body === 'string' &&
    value.body.trim().length > 0 &&
    isPositiveInteger(value.line) &&
    (startLine === undefined || (isPositiveInteger(startLine) && startLine <= value.line))
  )
}
