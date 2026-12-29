import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Repo } from '../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type {
  HostedMergeQueueJob,
  HostedMergeQueueReadResult
} from '../../../shared/source-control/merge-queue/hosted-merge-queue-types'
import { readGitHubMergeQueue } from '../../github/merge-queue/read-github-merge-queue'
import { readMergeQueueJobs } from '../../github/merge-queue/read-merge-queue-jobs'
import { staleOrError } from '../../github/merge-queue/merge-queue-departures'
import {
  dismissMergeQueueDepartures,
  getMergeQueueMemory
} from '../../github/merge-queue/merge-queue-memory'
import type { Store } from '../../persistence/loading-store/store'
import {
  assertRegisteredGitHubRepo,
  getGitHubLocalGitOptionArgs,
  getGitHubRepoConnectionId,
  readGitHubRepoUnlessWslStopped
} from '../../github/repositories/github-repo-routing'

type RepoArgs = { repoPath: string; repoId: string }

// Paired-server (runtime) projects and folder projects are out of scope for v1.
function isSupported(repo: Repo): boolean {
  return !isFolderRepo(repo) && !repo.executionHostId?.startsWith('runtime:')
}

export function registerMergeQueueHandlers(store: Store, ipc: IpcHandleRegistrar): void {
  ipc.handle(
    'mergeQueue:read',
    async (_event, args: RepoArgs): Promise<HostedMergeQueueReadResult> => {
      const repo = assertRegisteredGitHubRepo(args, store)
      if (!isSupported(repo)) {
        return { status: 'unsupported' }
      }
      try {
        // No wake: a background poll must never start a stopped WSL distro.
        return await readGitHubRepoUnlessWslStopped(store, repo, () =>
          readGitHubMergeQueue({
            repoId: repo.id,
            repoPath: repo.path,
            connectionId: getGitHubRepoConnectionId(repo),
            localGitOptions: getGitHubLocalGitOptionArgs(store, repo)[0]
          })
        )
      } catch {
        return staleOrError(getMergeQueueMemory(repo.id)?.last ?? null)
      }
    }
  )

  ipc.handle(
    'mergeQueue:jobs',
    async (_event, args: RepoArgs & { sha: string }): Promise<HostedMergeQueueJob[]> => {
      const repo = assertRegisteredGitHubRepo(args, store)
      if (!isSupported(repo)) {
        return []
      }
      return readMergeQueueJobs({
        repoPath: repo.path,
        connectionId: getGitHubRepoConnectionId(repo),
        localGitOptions: getGitHubLocalGitOptionArgs(store, repo)[0],
        sha: args.sha
      })
    }
  )

  ipc.handle('mergeQueue:dismiss', (_event, args: RepoArgs & { prNumbers: number[] }): void => {
    const repo = assertRegisteredGitHubRepo(args, store)
    dismissMergeQueueDepartures(repo.id, args.prNumbers)
  })
}
