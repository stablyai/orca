import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import { OptionalGhAccountExpectation } from '../../../shared/rpc-contract/github/github-repo-target-params'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../shared/github/repositories/repository-identity'
import type { GitHubPullRequestStateUpdate } from '../../../shared/work-items/issue-mutation-types'
import { markPRReadyForReview } from '../../github/client/update/pr-ready'
import { mergePR } from '../../github/client/merge/merge-pr'
import { normalizePRCheckHeadSha } from '../../../shared/github/checks/pr-check-head'
import { removePRReviewers, requestPRReviewers } from '../../github/client/update/pr-reviewers'
import { submitPRReview } from '../../github/client/create/submit-pr-review'
import type { GitHubPRReviewEvent } from '../../../shared/github/pull-requests/pr-review-submission'
import { rerunPRChecks } from '../../github/client/check/rerun-pr-checks'
import { setPRAutoMerge } from '../../github/client/merge/pr-auto-merge'
import { updatePRState } from '../../github/client/update/pr-state'
import { updatePRTitle } from '../../github/client/update/pr-details'
import type { Store } from '../../persistence/loading-store/store'
import {
  assertRegisteredGitHubRepo,
  getGitHubLocalGitOptionArgs,
  getGitHubRepoConnectionId,
  type GitHubRepoScopedArgs
} from './github-repo-routing'
import { broadcastGitHubWorkItemMutation } from '../../github/work-items/github-work-item-mutation-port'

function broadcastSuccessfulPRMutation(
  ok: boolean,
  repoPath: string,
  repoId: string,
  prNumber: number,
  senderId: number
): void {
  if (ok) {
    broadcastGitHubWorkItemMutation({ repoPath, repoId, type: 'pr', number: prNumber }, senderId)
  }
}

export function registerGitHubPRMutationHandlers(store: Store, ipc: IpcHandleRegistrar): void {
  ipc.handle(
    'gh:updatePRTitle',
    async (
      event,
      args: { repoPath: string; prNumber: number; title: string; prRepo?: GitHubOwnerRepo | null }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const ok = await updatePRTitle(
        repo.path,
        args.prNumber,
        args.title,
        getGitHubRepoConnectionId(repo),
        args.prRepo ?? null,
        ...getGitHubLocalGitOptionArgs(store, repo)
      )
      broadcastSuccessfulPRMutation(ok, repo.path, repo.id, args.prNumber, event.sender.id)
      return ok
    }
  )

  ipc.handle(
    'gh:mergePR',
    async (
      event,
      args: GitHubRepoScopedArgs & {
        prNumber: number
        method?: 'merge' | 'squash' | 'rebase'
        prRepo?: GitHubOwnerRepo | null
        expectedHeadSha?: string | null
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const result = await mergePR(
        repo.path,
        args.prNumber,
        args.method,
        getGitHubRepoConnectionId(repo),
        args.prRepo ?? null,
        normalizePRCheckHeadSha(args.expectedHeadSha) ?? null,
        ...getGitHubLocalGitOptionArgs(store, repo)
      )
      broadcastSuccessfulPRMutation(result.ok, repo.path, repo.id, args.prNumber, event.sender.id)
      return result
    }
  )

  ipc.handle(
    'gh:setPRAutoMerge',
    async (
      event,
      args: GitHubRepoScopedArgs & {
        prNumber: number
        enabled: boolean
        method?: 'merge' | 'squash' | 'rebase'
        prRepo?: GitHubOwnerRepo | null
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const result = await setPRAutoMerge(
        repo.path,
        args.prNumber,
        args.enabled,
        args.method,
        getGitHubRepoConnectionId(repo),
        args.prRepo ?? null,
        ...getGitHubLocalGitOptionArgs(store, repo)
      )
      broadcastSuccessfulPRMutation(result.ok, repo.path, repo.id, args.prNumber, event.sender.id)
      return result
    }
  )

  ipc.handle(
    'gh:updatePRState',
    async (
      event,
      args: GitHubRepoScopedArgs & {
        prNumber: number
        updates: GitHubPullRequestStateUpdate
        prRepo?: GitHubOwnerRepo | null
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      if (
        typeof args.prNumber !== 'number' ||
        !Number.isInteger(args.prNumber) ||
        args.prNumber < 1
      ) {
        return { ok: false, error: 'Invalid pull request number' }
      }
      const result = await updatePRState(
        repo.path,
        args.prNumber,
        args.updates,
        getGitHubRepoConnectionId(repo),
        args.prRepo ?? null,
        ...getGitHubLocalGitOptionArgs(store, repo)
      )
      broadcastSuccessfulPRMutation(result.ok, repo.path, repo.id, args.prNumber, event.sender.id)
      return result
    }
  )

  ipc.handle(
    'gh:markPRReadyForReview',
    async (
      event,
      args: GitHubRepoScopedArgs & {
        prNumber: number
        prRepo?: GitHubOwnerRepo | null
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      if (
        typeof args.prNumber !== 'number' ||
        !Number.isInteger(args.prNumber) ||
        args.prNumber < 1
      ) {
        return { ok: false, error: 'Invalid pull request number' }
      }
      const result = await markPRReadyForReview(
        repo.path,
        args.prNumber,
        getGitHubRepoConnectionId(repo),
        args.prRepo ?? null,
        ...getGitHubLocalGitOptionArgs(store, repo)
      )
      broadcastSuccessfulPRMutation(result.ok, repo.path, repo.id, args.prNumber, event.sender.id)
      return result
    }
  )

  ipc.handle(
    'gh:rerunPRChecks',
    async (
      _event,
      args: GitHubRepoScopedArgs & {
        prNumber: number
        headSha?: string
        failedOnly?: boolean
        prRepo?: GitHubOwnerRepo | null
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      if (
        typeof args.prNumber !== 'number' ||
        !Number.isInteger(args.prNumber) ||
        args.prNumber < 1
      ) {
        return { ok: false, error: 'Invalid pull request number' }
      }
      return rerunPRChecks(
        repo.path,
        args.prNumber,
        { headSha: args.headSha, failedOnly: args.failedOnly, prRepo: args.prRepo ?? null },
        getGitHubRepoConnectionId(repo),
        ...getGitHubLocalGitOptionArgs(store, repo)
      )
    }
  )

  ipc.handle(
    'gh:requestPRReviewers',
    async (
      event,
      args: GitHubRepoScopedArgs & {
        prNumber: number
        reviewers: string[]
        prRepo?: GitHubOwnerRepo | null
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const result = await requestPRReviewers(
        repo.path,
        args.prNumber,
        args.reviewers,
        getGitHubRepoConnectionId(repo),
        args.prRepo ?? null,
        ...getGitHubLocalGitOptionArgs(store, repo)
      )
      broadcastSuccessfulPRMutation(result.ok, repo.path, repo.id, args.prNumber, event.sender.id)
      return result
    }
  )

  ipc.handle(
    'gh:removePRReviewers',
    async (
      event,
      args: GitHubRepoScopedArgs & {
        prNumber: number
        reviewers: string[]
        prRepo?: GitHubOwnerRepo | null
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const result = await removePRReviewers(
        repo.path,
        args.prNumber,
        args.reviewers,
        getGitHubRepoConnectionId(repo),
        args.prRepo ?? null,
        ...getGitHubLocalGitOptionArgs(store, repo)
      )
      broadcastSuccessfulPRMutation(result.ok, repo.path, repo.id, args.prNumber, event.sender.id)
      return result
    }
  )

  ipc.handle(
    'gh:submitPRReview',
    async (
      event,
      args: GitHubRepoScopedArgs & {
        prNumber: number
        reviewEvent: GitHubPRReviewEvent
        expectedGhAccount?: GhAccountBinding | null
        body: string
        commitId?: string | null
        prRepo?: GitHubOwnerRepo | null
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const result = await submitPRReview(
        repo.path,
        {
          prNumber: args.prNumber,
          event: args.reviewEvent,
          expectedGhAccount: OptionalGhAccountExpectation.parse(args.expectedGhAccount),
          body: args.body,
          commitId: args.commitId ?? null,
          prRepo: args.prRepo ?? null
        },
        getGitHubRepoConnectionId(repo),
        ...getGitHubLocalGitOptionArgs(store, repo)
      )
      broadcastSuccessfulPRMutation(result.ok, repo.path, repo.id, args.prNumber, event.sender.id)
      return result
    }
  )
}
