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
  isRepoOnCatalogHost,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { getDefaultBaseRefAsync as getBaseRefDefault } from '../../git/refs/resolution/repo-default-base-ref'
import { getRemoteCount } from '../../git/remotes/repo-remote-queries'
import { searchBaseRefDetails } from '../../git/refs/resolution/repo-base-ref-search'
import { getProjectRuntimeReadGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { searchBranchRefSnapshot } from '../../git/refs/snapshot/branch-ref-snapshot'
import { resolveProjectGitMember } from '../../runtime/workspaces/task-folder/project-member-source'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'

type BaseRefQueryArgs = {
  repoId: string
  memberId?: string
  query: string
  limit?: number
  hostId?: ExecutionHostId
}

export function registerBaseRefQueryHandlers(
  store: Store,
  ipc: IpcHandleRegistrar,
  broadcastWhenWslDistroRunning?: (distro: string, key: string) => void
): void {
  ipc.handle(
    'repos:getBaseRefDefault',
    async (
      _event,
      args: { repoId: string; hostId?: ExecutionHostId }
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
      // Opening Settings must not start a stopped distro (E9); the renderer re-asks once it runs.
      const blocked = await blockedWslDistroForPath(repo.path, git.wslDistro)
      if (blocked?.state === 'offline') {
        // An offline bridge project (slice 10): nothing to wait for, so no running-distro poll.
        return { defaultBaseRef: null, remoteCount: 0 }
      }
      if (blocked) {
        broadcastWhenWslDistroRunning?.(blocked.distro, `base-ref-default:${repo.id}`)
        return { defaultBaseRef: null, remoteCount: 0, refusedWslDistro: blocked.distro }
      }
      const [defaultBaseRef, remoteCount] = await Promise.all([
        getBaseRefDefault(repo.path, git),
        getRemoteCount(repo.path, git)
      ])
      return { defaultBaseRef, remoteCount }
    }
  )

  ipc.handle('repos:searchBaseRefs', async (_event, args: BaseRefQueryArgs) => {
    return (await searchBaseRefDetailsForRepo(store, args)).map((entry) => entry.refName)
  })

  ipc.handle('repos:searchBaseRefDetails', async (_event, args: BaseRefQueryArgs) => {
    return searchBaseRefDetailsForRepo(store, args)
  })
}

async function searchBaseRefDetailsForRepo(
  store: Store,
  args: BaseRefQueryArgs
): Promise<BaseRefSearchResult[]> {
  const repo = getRepoForExecutionHost(store, args.repoId, args.hostId)
  if (!repo || (isFolderRepo(repo) && args.memberId === undefined)) {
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
  if (args.memberId !== undefined) {
    if (!args.memberId || !isRepoOnCatalogHost(repo)) {
      return []
    }
    // A disk member need not be a registered repository. Resolve its path on the host.
    const member = resolveProjectGitMember(store, repo, args.memberId)
    if (!member || (member.linkedRepo && !isRepoOnCatalogHost(member.linkedRepo))) {
      return []
    }
    // Disk members use the snapshot reader's path routing, including the UNC share's own distro.
    const git = member.linkedRepo ? getProjectRuntimeReadGitOptions(store, member.linkedRepo) : {}
    return searchBranchRefSnapshot(member.sourcePath, args.query, limit, {
      ...git,
      requireCheckoutRoot: true
    })
  }
  return searchBaseRefDetails(
    repo.path,
    args.query,
    limit,
    true,
    getProjectRuntimeReadGitOptions(store, repo)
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
