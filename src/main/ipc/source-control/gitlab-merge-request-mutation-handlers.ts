import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type {
  GitLabMRInlineCommentInput,
  GitLabMRUpdate
} from '../../../shared/gitlab/gitlab-types'
import type { TaskSourceContext } from '../../../shared/work-items/task-source-context'
import type { Store } from '../../persistence/loading-store/store'
import {
  addMRComment,
  addMRInlineComment,
  resolveMRDiscussion,
  updateMRReviewers
} from '../../gitlab/merge-requests/merge-request-review-mutations'
import {
  closeMR,
  mergeMR,
  reopenMR
} from '../../gitlab/merge-requests/merge-request-state-mutations'
import { updateMR } from '../../gitlab/merge-requests/merge-request-update'
import type { ProjectRef } from '../../gitlab/projects/project-ref-parser'

import {
  type GitLabRepoSelectorArgs,
  assertRegisteredRepo,
  localGitOptionArgs,
  repoConnectionId
} from './gitlab-repo-access'
import { invalidateHostedReviewBranchCache } from '../../source-control/hosted-review-branch-cache'
import { getStoredRepoExecutionHostId } from '../../workspaces/execution-host/repo-execution-host'
import { refreshGitLabApprovals } from '../../gitlab/merge-requests/mr-approval-batch'

type GitLabMRMutationArgs = GitLabRepoSelectorArgs & {
  iid: number
  projectRef?: ProjectRef | null
}

export function registerGitLabMergeRequestMutationHandlers(
  store: Store,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('gitlab:closeMR', async (_event, args: GitLabMRMutationArgs) => {
    const repo = assertRegisteredRepo(args, store)
    return closeMR(
      repo.path,
      args.iid,
      repo.issueSourcePreference,
      repoConnectionId(repo),
      args.projectRef,
      ...localGitOptionArgs(store, repo)
    )
  })

  ipc.handle('gitlab:reopenMR', async (_event, args: GitLabMRMutationArgs) => {
    const repo = assertRegisteredRepo(args, store)
    return reopenMR(
      repo.path,
      args.iid,
      repo.issueSourcePreference,
      repoConnectionId(repo),
      args.projectRef,
      ...localGitOptionArgs(store, repo)
    )
  })

  ipc.handle(
    'gitlab:mergeMR',
    async (_event, args: GitLabMRMutationArgs & { method?: 'merge' | 'squash' | 'rebase' }) => {
      const repo = assertRegisteredRepo(args, store)
      return mergeMR(
        repo.path,
        args.iid,
        args.method ?? 'merge',
        repo.issueSourcePreference,
        repoConnectionId(repo),
        args.projectRef,
        ...localGitOptionArgs(store, repo)
      )
    }
  )

  ipc.handle(
    'gitlab:updateMR',
    async (_event, args: GitLabMRMutationArgs & { updates: GitLabMRUpdate }) => {
      const repo = assertRegisteredRepo(args, store)
      try {
        return await updateMR(
          repo.path,
          args.iid,
          args.updates,
          repo.issueSourcePreference,
          repoConnectionId(repo),
          args.projectRef,
          ...localGitOptionArgs(store, repo)
        )
      } finally {
        if (args.updates.approval) {
          await refreshGitLabApprovals(repo.path)
        }
        // Why: the sidebar refresh reads through the host's 60s review cache; drop it so approval merge status shows at once.
        invalidateHostedReviewBranchCache(repo.path, getStoredRepoExecutionHostId(repo))
      }
    }
  )

  ipc.handle(
    'gitlab:updateMRReviewers',
    async (
      _event,
      args: {
        repoPath: string
        repoId?: string | null
        sourceContext?: TaskSourceContext | null
        iid: number
        reviewerIds: number[]
        projectRef?: ProjectRef | null
      }
    ) => {
      const repo = assertRegisteredRepo(args, store)
      return updateMRReviewers(
        repo.path,
        args.iid,
        args.reviewerIds,
        repo.issueSourcePreference,
        repoConnectionId(repo),
        args.projectRef,
        ...localGitOptionArgs(store, repo)
      )
    }
  )

  ipc.handle(
    'gitlab:addMRComment',
    async (_event, args: GitLabRepoSelectorArgs & { iid: number; body: string }) => {
      const repo = assertRegisteredRepo(args, store)
      return addMRComment(
        repo.path,
        args.iid,
        args.body,
        repo.issueSourcePreference,
        repoConnectionId(repo),
        undefined,
        ...localGitOptionArgs(store, repo)
      )
    }
  )

  ipc.handle(
    'gitlab:addMRInlineComment',
    async (
      _event,
      args: {
        repoPath: string
        repoId?: string | null
        sourceContext?: TaskSourceContext | null
        iid: number
        input: GitLabMRInlineCommentInput
        projectRef?: ProjectRef | null
      }
    ) => {
      const repo = assertRegisteredRepo(args, store)
      return addMRInlineComment(
        repo.path,
        args.iid,
        args.input,
        repo.issueSourcePreference,
        repoConnectionId(repo),
        args.projectRef,
        ...localGitOptionArgs(store, repo)
      )
    }
  )

  ipc.handle(
    'gitlab:resolveMRDiscussion',
    async (_event, args: GitLabMRMutationArgs & { discussionId: string; resolved: boolean }) => {
      const repo = assertRegisteredRepo(args, store)
      return resolveMRDiscussion(
        repo.path,
        args.iid,
        args.discussionId,
        args.resolved,
        repo.issueSourcePreference,
        repoConnectionId(repo),
        args.projectRef,
        ...localGitOptionArgs(store, repo)
      )
    }
  )
}
