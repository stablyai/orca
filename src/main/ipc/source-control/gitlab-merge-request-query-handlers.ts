import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { TaskSourceContext } from '../../../shared/work-items/task-source-context'
import type { Store } from '../../persistence/loading-store/store'
import type { GitLabMRInvolvement } from '../../../shared/gitlab/gitlab-types'
import {
  gitLabLabelFilterError,
  normalizeGitLabMRInvolvement,
  normalizeGitLabMRListState,
  normalizeGitLabPositiveInteger,
  normalizeGitLabSearchQuery
} from '../../gitlab/requests/gitlab-preload-args'
import {
  getMergeRequest,
  getMergeRequestForBranch
} from '../../gitlab/merge-requests/merge-request-lookup'
import { listMergeRequests } from '../../gitlab/merge-requests/merge-request-list'

import {
  type GitLabRepoSelectorArgs,
  assertRegisteredRepo,
  hostedReviewOptionArgs,
  readGitLabRepoUnlessWslStopped,
  repoConnectionId
} from './gitlab-repo-access'

export function registerGitLabMergeRequestQueryHandlers(
  store: Store,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle(
    'gitlab:mrForBranch',
    async (
      _event,
      args: GitLabRepoSelectorArgs & { branch: string; linkedMRIid?: number | null }
    ) => {
      const repo = assertRegisteredRepo(args, store)
      return getMergeRequestForBranch(
        repo.path,
        args.branch,
        args.linkedMRIid ?? null,
        repoConnectionId(repo),
        ...hostedReviewOptionArgs(store, repo)
      )
    }
  )

  ipc.handle('gitlab:mr', async (_event, args: GitLabRepoSelectorArgs & { iid: number }) => {
    const repo = assertRegisteredRepo(args, store)
    return getMergeRequest(
      repo.path,
      args.iid,
      repoConnectionId(repo),
      ...hostedReviewOptionArgs(store, repo)
    )
  })

  ipc.handle(
    'gitlab:listMRs',
    async (
      _event,
      args: {
        repoPath: string
        repoId?: string | null
        sourceContext?: TaskSourceContext | null
        state?: 'opened' | 'merged' | 'closed' | 'all'
        page?: number
        perPage?: number
        query?: string
        involvement?: GitLabMRInvolvement
        wakeWslDistro?: boolean
        labels?: string[]
      }
    ) => {
      const repo = assertRegisteredRepo(args, store)
      const state = normalizeGitLabMRListState(args.state)
      const page = normalizeGitLabPositiveInteger(args.page, 1, 10_000)
      const perPage = normalizeGitLabPositiveInteger(args.perPage, 20, 100)
      const labelError = gitLabLabelFilterError(args.labels)
      if (labelError) {
        return { items: [], page, perPage, totalCount: 0, totalPages: 0, error: labelError }
      }
      return readGitLabRepoUnlessWslStopped(
        store,
        repo,
        (localGitArgs) =>
          listMergeRequests(
            repo.path,
            state,
            page,
            perPage,
            repo.issueSourcePreference,
            normalizeGitLabSearchQuery(args.query),
            repoConnectionId(repo),
            localGitArgs[0] ?? {},
            {
              involvement: normalizeGitLabMRInvolvement(args.involvement),
              labels: args.labels
            }
          ),
        args.wakeWslDistro
      )
    }
  )
}
