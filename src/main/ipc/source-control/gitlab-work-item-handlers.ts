import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { TaskSourceContext } from '../../../shared/work-items/task-source-context'
import type { Store } from '../../persistence/loading-store/store'
import {
  normalizeGitLabMRListState,
  normalizeGitLabPositiveInteger,
  normalizeGitLabSearchQuery
} from '../../gitlab/requests/gitlab-preload-args'
import { recordGitLabProjectRecent } from '../../gitlab/projects/gitlab-project-recents'
import { getWorkItemByProjectRef, listWorkItems } from '../../gitlab/work-items/work-item-queries'
import { getWorkItemDetails } from '../../gitlab/work-items/work-item-details'
import type { ProjectRef } from '../../gitlab/projects/project-ref-parser'

import {
  type GitLabRepoSelectorArgs,
  assertRegisteredRepo,
  localGitOptionArgs,
  repoConnectionId
} from './gitlab-repo-access'
import { guardWslUncPathAccess } from '../../wsl/filesystem/wsl-unc-access-gate'

export function registerGitLabWorkItemHandlers(store: Store, ipc: IpcHandleRegistrar): void {
  ipc.handle(
    'gitlab:listWorkItems',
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
      }
    ) => {
      const repo = assertRegisteredRepo(args, store)
      const localGitArgs = localGitOptionArgs(store, repo)
      // Listed as the new-workspace dialog opens or the user types: no user act, so a stopped distro refuses (E9).
      return guardWslUncPathAccess(
        repo.path,
        () =>
          listWorkItems(
            repo.path,
            normalizeGitLabMRListState(args.state),
            normalizeGitLabPositiveInteger(args.page, 1, 10_000),
            normalizeGitLabPositiveInteger(args.perPage, 20, 100),
            repo.issueSourcePreference,
            normalizeGitLabSearchQuery(args.query),
            repoConnectionId(repo),
            ...localGitArgs
          ),
        { wslDistro: localGitArgs[0]?.wslDistro }
      )
    }
  )

  ipc.handle(
    'gitlab:workItemDetails',
    async (
      _event,
      args: GitLabRepoSelectorArgs & {
        iid: number
        type: 'issue' | 'mr'
        includeReviewDetails?: boolean
        /** A checks-panel poll: refused rather than booting a stopped WSL distro (E9). */
        background?: boolean
        projectRef?: ProjectRef | null
      }
    ) => {
      const repo = assertRegisteredRepo(args, store)
      const localGitOptions = localGitOptionArgs(store, repo)[0] ?? {}
      const read = (): ReturnType<typeof getWorkItemDetails> =>
        getWorkItemDetails(
          repo.path,
          args.iid,
          args.type,
          repo.issueSourcePreference,
          repoConnectionId(repo),
          args.projectRef,
          localGitOptions,
          // Only the phone reads viewerDidAuthor, so desktop skips the `glab api user` lookup.
          { includeReviewDetails: args.includeReviewDetails, markViewerComments: false }
        )
      return args.background
        ? guardWslUncPathAccess(repo.path, read, { wslDistro: localGitOptions.wslDistro })
        : read()
    }
  )

  // Pasted URLs can name another project; use the parsed path instead of cwd.
  ipc.handle(
    'gitlab:workItemByPath',
    async (
      _event,
      args: GitLabRepoSelectorArgs & {
        host: string
        path: string
        iid: number
        type: 'issue' | 'mr'
      }
    ) => {
      const repo = assertRegisteredRepo(args, store)
      const projectRef: ProjectRef = { host: args.host, path: args.path }
      const result = await getWorkItemByProjectRef(
        repo.path,
        projectRef,
        args.iid,
        args.type,
        repoConnectionId(repo),
        ...localGitOptionArgs(store, repo)
      )
      // Failed lookups must not add unreadable projects to recents.
      if (result) {
        recordGitLabProjectRecent(store, args.host, args.path)
      }
      return result
    }
  )
}
