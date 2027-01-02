import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { toGitLabJobLogExcerptResult } from '#shared/source-control/checks/gitlab/gitlab-job-log-excerpt'
import type { Store } from '../../persistence/loading-store/store'
import type { LocalGitExecOptions } from '../../gitlab/projects/gitlab-known-host-probe'
import { getJobTrace, retryJob } from '../../gitlab/pipelines/pipeline-job-mutations'
import type { ProjectRef } from '../../gitlab/projects/project-ref-parser'

import {
  type GitLabRepoSelectorArgs,
  assertRegisteredRepo,
  localGitOptionArgs,
  readGitLabRepoUnlessWslStopped,
  repoConnectionId
} from './gitlab-repo-access'

export function registerGitLabCiJobHandlers(store: Store, ipc: IpcHandleRegistrar): void {
  ipc.handle(
    'gitlab:jobTrace',
    async (
      _event,
      args: GitLabRepoSelectorArgs & {
        jobId: number
        projectRef?: ProjectRef | null
        logExcerpt?: boolean
        wakeWslDistro?: boolean
      }
    ) => {
      const repo = assertRegisteredRepo(args, store)
      const read = (localGitArgs: [] | [LocalGitExecOptions]) =>
        getJobTrace(
          repo.path,
          args.jobId,
          repo.issueSourcePreference,
          repoConnectionId(repo),
          args.projectRef,
          ...localGitArgs
        )
      const result =
        args.wakeWslDistro === false
          ? await readGitLabRepoUnlessWslStopped(store, repo, read, false)
          : await read(localGitOptionArgs(store, repo))
      return args.logExcerpt ? toGitLabJobLogExcerptResult(result) : result
    }
  )

  ipc.handle(
    'gitlab:retryJob',
    async (
      _event,
      args: GitLabRepoSelectorArgs & { jobId: number; projectRef?: ProjectRef | null }
    ) => {
      const repo = assertRegisteredRepo(args, store)
      return retryJob(
        repo.path,
        args.jobId,
        repo.issueSourcePreference,
        repoConnectionId(repo),
        args.projectRef,
        ...localGitOptionArgs(store, repo)
      )
    }
  )
}
