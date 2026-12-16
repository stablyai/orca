import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import { OptionalGhAccountExpectation } from '../../../shared/rpc-contract/github/github-repo-target-params'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../shared/github/repositories/repository-identity'
import type { GitHubIssueUpdate } from '../../../shared/work-items/issue-mutation-types'
import type { TaskSourceContext } from '../../../shared/work-items/task-source-context'
import { addIssueComment } from '../../github/issues/issue-comment'
import { listAssignableUsers, listLabels } from '../../github/issues/issue-field-options'
import { updateIssue } from '../../github/issues/issue-update'
import type { Store } from '../../persistence/loading-store/store'
import {
  assertRegisteredGitHubRepo,
  getGitHubLocalGitOptionArgs,
  getGitHubRepoConnectionId,
  type GitHubRepoScopedArgs
} from './github-repo-routing'
import { broadcastGitHubWorkItemMutation } from '../../github/work-items/github-work-item-mutation-port'

export function registerGitHubIssueMutationHandlers(store: Store, ipc: IpcHandleRegistrar): void {
  ipc.handle(
    'gh:updateIssue',
    async (
      event,
      args: GitHubRepoScopedArgs & {
        number: number
        updates: GitHubIssueUpdate
        ownerRepo?: GitHubOwnerRepo
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      if (typeof args.number !== 'number' || !Number.isInteger(args.number) || args.number < 1) {
        return { ok: false, error: 'Invalid issue number' }
      }
      if (!args.updates || typeof args.updates !== 'object') {
        return { ok: false, error: 'Updates object is required' }
      }
      const result = await updateIssue(
        repo.path,
        args.number,
        args.updates,
        getGitHubRepoConnectionId(repo),
        getGitHubLocalGitOptionArgs(store, repo)[0],
        repo.issueSourcePreference,
        ...(args.ownerRepo ? [args.ownerRepo] : [])
      )
      if (result.ok) {
        broadcastGitHubWorkItemMutation(
          { repoPath: repo.path, repoId: repo.id, type: 'issue', number: args.number },
          event.sender.id
        )
      }
      return result
    }
  )

  ipc.handle(
    'gh:addIssueComment',
    async (
      event,
      args: {
        repoPath: string
        repoId?: string
        sourceContext?: TaskSourceContext | null
        number: number
        body: string
        type?: 'issue' | 'pr'
        prRepo?: GitHubOwnerRepo | null
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      if (typeof args.number !== 'number' || !Number.isInteger(args.number) || args.number < 1) {
        return { ok: false, error: 'Invalid issue number' }
      }
      if (!args.body?.trim()) {
        return { ok: false, error: 'Comment body required' }
      }
      const result = await addIssueComment(
        repo.path,
        args.number,
        args.body.trim(),
        getGitHubRepoConnectionId(repo),
        args.prRepo ?? null,
        getGitHubLocalGitOptionArgs(store, repo)[0],
        // Issue-source preference must not change PR comment resolution.
        args.type === 'pr' ? undefined : repo.issueSourcePreference
      )
      if (result.ok) {
        broadcastGitHubWorkItemMutation(
          {
            repoPath: repo.path,
            repoId: repo.id,
            type: args.type ?? 'issue',
            number: args.number
          },
          event.sender.id
        )
      }
      return result
    }
  )

  ipc.handle(
    'gh:listLabels',
    (
      _event,
      args: GitHubRepoScopedArgs & {
        ownerRepo?: GitHubOwnerRepo
        expectedGhAccount?: GhAccountBinding | null
        includeColors?: boolean
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const localGitOptions = getGitHubLocalGitOptionArgs(store, repo)
      const connectionId = getGitHubRepoConnectionId(repo)
      const expectedGhAccount = OptionalGhAccountExpectation.parse(args.expectedGhAccount)
      const includeColors = args.includeColors === true
      if (includeColors) {
        return listLabels(
          repo.path,
          repo.issueSourcePreference,
          connectionId,
          localGitOptions[0],
          args.ownerRepo,
          expectedGhAccount,
          true
        )
      }
      if (expectedGhAccount !== undefined) {
        return listLabels(
          repo.path,
          repo.issueSourcePreference,
          connectionId,
          localGitOptions[0],
          args.ownerRepo,
          expectedGhAccount
        )
      }
      if (args.ownerRepo) {
        return listLabels(
          repo.path,
          repo.issueSourcePreference,
          connectionId,
          localGitOptions[0],
          args.ownerRepo
        )
      }
      return listLabels(repo.path, repo.issueSourcePreference, connectionId, ...localGitOptions)
    }
  )

  ipc.handle(
    'gh:listAssignableUsers',
    (
      _event,
      args: GitHubRepoScopedArgs & {
        ownerRepo?: GitHubOwnerRepo
        expectedGhAccount?: GhAccountBinding | null
      }
    ) => {
      const repo = assertRegisteredGitHubRepo(args, store)
      const localGitOptions = getGitHubLocalGitOptionArgs(store, repo)
      const connectionId = getGitHubRepoConnectionId(repo)
      const expectedGhAccount = OptionalGhAccountExpectation.parse(args.expectedGhAccount)
      if (expectedGhAccount !== undefined) {
        return listAssignableUsers(
          repo.path,
          repo.issueSourcePreference,
          connectionId,
          localGitOptions[0],
          args.ownerRepo,
          expectedGhAccount
        )
      }
      if (args.ownerRepo) {
        return listAssignableUsers(
          repo.path,
          repo.issueSourcePreference,
          connectionId,
          localGitOptions[0],
          args.ownerRepo
        )
      }
      return listAssignableUsers(
        repo.path,
        repo.issueSourcePreference,
        connectionId,
        ...localGitOptions
      )
    }
  )
}
