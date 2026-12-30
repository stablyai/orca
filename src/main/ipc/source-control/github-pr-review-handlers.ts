import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import { OptionalGhAccountExpectation } from '../../../shared/rpc-contract/github/github-repo-target-params'
import { registerIpcHandlers, type IpcHandleRegistrar } from '../lazy-ipc-group'
import type { GitHubPRReviewChannel } from '../../../shared/github/github-ipc-channels'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../shared/github/repositories/repository-identity'
import type { TaskSourceContext } from '../../../shared/work-items/task-source-context'
import {
  addPRReviewComment,
  addPRReviewCommentReply
} from '../../github/client/create/add-pr-review-comment'
import { setPRFileViewed } from '../../github/client/update/pr-file-viewed'
import type { Store } from '../../persistence/loading-store/store'
import {
  assertRegisteredGitHubRepo,
  getGitHubLocalGitOptionArgs,
  getGitHubRepoConnectionId
} from '../../github/repositories/github-repo-routing'
import { broadcastGitHubWorkItemMutation } from '../../github/work-items/github-work-item-mutation-port'

export function registerGitHubPRReviewHandlers(
  store: Store,
  ipc: IpcHandleRegistrar<GitHubPRReviewChannel>
): void {
  registerIpcHandlers(ipc, {
    'gh:setPRFileViewed': async (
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
    },
    'gh:addPRReviewCommentReply': async (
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
      const result = await addPRReviewCommentReply({
        repoPath: repo.path,
        prNumber: args.prNumber,
        commentId: args.commentId,
        body: args.body.trim(),
        threadId: args.threadId,
        path: args.path,
        line: args.line,
        connectionId: getGitHubRepoConnectionId(repo),
        prRepo: args.prRepo ?? null,
        localGitOptions: getGitHubLocalGitOptionArgs(store, repo)[0]
      })
      if (result.ok) {
        broadcastGitHubWorkItemMutation(
          { repoPath: repo.path, repoId: repo.id, type: 'pr', number: args.prNumber },
          event.sender.id
        )
      }
      return result
    },
    'gh:addPRReviewComment': async (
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
  })
}
