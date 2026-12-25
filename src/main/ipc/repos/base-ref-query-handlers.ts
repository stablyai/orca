import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import type {
  BaseRefDefaultResult,
  BaseRefSearchResult,
  Repo
} from '../../../shared/repository/repo-types'
import {
  clampRepoSearchRefsLimit,
  REPO_SEARCH_REFS_DEFAULT_LIMIT,
  isRepoSearchRefsRequestLimit
} from '../../../shared/git/refs/repo-search-limits'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { getDefaultBaseRefAsync as getBaseRefDefault } from '../../git/refs/resolution/repo-default-base-ref'
import { getRemoteCount } from '../../git/remotes/repo-remote-queries'
import { searchBaseRefDetails } from '../../git/refs/resolution/repo-base-ref-search'
import { getProjectRuntimeReadGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import {
  blockedWslDistroForPath,
  guardWslUncPathAccess
} from '../../wsl/filesystem/wsl-unc-access-gate'
import { wslBridgeOfflineSubjectOfPath } from '../../wsl/host-lifecycle/wsl-bridge-offline'

export function registerBaseRefQueryHandlers(
  store: Store,
  ipc: IpcHandleRegistrar,
  broadcastWhenWslDistroRunning?: (distro: string, key: string) => void
): void {
  ipc.handle(
    'repos:getBaseRefDefault',
    async (
      _event,
      args: {
        repoId: string
        hostId?: ExecutionHostId
        /** The picker's Retry: a user act that may start the stopped distro. */
        wakeWslDistro?: boolean
      }
    ): Promise<BaseRefDefaultResult> => {
      const repo = getRepoForExecutionHost(store, args.repoId, args.hostId)
      if (!repo || isFolderRepo(repo)) {
        // Folder projects have no Git base ref; null prevents a fabricated renderer default.
        return { defaultBaseRef: null, remoteCount: 0 }
      }
      // SSH Git state is unavailable to this local handler.
      if (getRepoRoutingConnectionId(repo)) {
        return { defaultBaseRef: null, remoteCount: 0 }
      }
      // Where the project's runtime runs Git; a runtime needing repair reads with host Git.
      const git = getProjectRuntimeReadGitOptions(store, repo)
      // Opening Settings must not start a stopped distro; the renderer re-asks once it runs.
      // Retry goes ahead whatever WSL answers, so it asks only what needs no wsl.exe list.
      const wake = args.wakeWslDistro === true
      const blocked = wake ? null : await blockedWslDistroForPath(repo.path, git.wslDistro)
      if (blocked?.state === 'offline' || (wake && wslBridgeOfflineSubjectOfPath(repo.path))) {
        // An offline bridge project: nothing to wait for, so no running-distro poll.
        return { defaultBaseRef: null, remoteCount: 0 }
      }
      if (blocked) {
        broadcastWhenWslDistroRunning?.(blocked.distro, `base-ref-default:${repo.id}`)
        return {
          defaultBaseRef: null,
          remoteCount: 0,
          refusedWslDistro: blocked.distro,
          refusedWslDistroState: blocked.state
        }
      }
      const [defaultBaseRef, remoteCount] = await guardWslUncPathAccess(
        repo.path,
        () => Promise.all([getBaseRefDefault(repo.path, git), getRemoteCount(repo.path, git)]),
        { wake, wslDistro: git.wslDistro }
      )
      return { defaultBaseRef, remoteCount }
    }
  )

  ipc.handle('repos:searchBaseRefs', async (_event, args: SearchBaseRefsArgs) => {
    return (await searchBaseRefDetailsForRepo(store, args)).map((entry) => entry.refName)
  })

  ipc.handle(
    'repos:searchBaseRefDetails',
    async (
      _event,
      args: { repoId: string; query: string; limit?: number; hostId?: ExecutionHostId }
    ) => {
      return searchBaseRefDetailsForRepo(store, args, { rejectOnFailure: true })
    }
  )
}

type SearchBaseRefsArgs = {
  repoId: string
  query: string
  limit?: number
  hostId?: ExecutionHostId
  /** The picker's Retry: a user act that may start the stopped distro. */
  wakeWslDistro?: boolean
}

async function searchBaseRefDetailsForRepo(
  store: Store,
  args: SearchBaseRefsArgs,
  options: { rejectOnFailure?: boolean } = {}
): Promise<BaseRefSearchResult[]> {
  const repo = getRepoForExecutionHost(store, args.repoId, args.hostId)
  if (!repo || isFolderRepo(repo)) {
    return []
  }
  const requestedLimit = args.limit ?? REPO_SEARCH_REFS_DEFAULT_LIMIT
  if (!isRepoSearchRefsRequestLimit(requestedLimit)) {
    return []
  }
  // Bound Git work and retained results while accepting oversized IPC page requests.
  const limit = clampRepoSearchRefsLimit(requestedLimit)
  if (getRepoRoutingConnectionId(repo)) {
    return []
  }
  const git = getProjectRuntimeReadGitOptions(store, repo)
  // Opening the picker is no user act: a stopped distro refuses until Retry wakes it.
  return guardWslUncPathAccess(
    repo.path,
    () => searchBaseRefDetails(repo.path, args.query, limit, true, git, options),
    { wake: args.wakeWslDistro === true, wslDistro: git.wslDistro }
  )
}

function getRepoForExecutionHost(
  store: Store,
  repoId: string,
  hostId?: ExecutionHostId
): Repo | null {
  if (!hostId) {
    return store.getRepo(repoId) ?? null
  }
  // Repo IDs can collide across hosts; read the host selected for the corresponding write.
  return (
    store
      .getRepos()
      .find((repo) => repo.id === repoId && getRepoExecutionHostId(repo) === hostId) ?? null
  )
}
