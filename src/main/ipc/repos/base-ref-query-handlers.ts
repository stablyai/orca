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
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getDefaultBaseRefAsync as getBaseRefDefault } from '../../git/refs/resolution/repo-default-base-ref'
import { getRemoteCount } from '../../git/remotes/repo-remote-queries'
import { searchBaseRefDetails } from '../../git/refs/resolution/repo-base-ref-search'
import { getProjectRuntimeReadGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import {
  blockedWslDistroForPath,
  guardWslUncPathAccess,
  wslGitRuntimeDistro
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
      return readGuardedBaseRefDefault(
        repo.path,
        git,
        args.wakeWslDistro === true,
        `base-ref-default:${repo.id}`,
        broadcastWhenWslDistroRunning
      )
    }
  )

  ipc.handle('repos:searchBaseRefs', async (_event, args: SearchBaseRefsArgs) => {
    return (await searchBaseRefDetailsForRepo(store, args)).map((entry) => entry.refName)
  })

  ipc.handle(
    'repos:searchBaseRefDetails',
    async (
      _event,
      args: {
        repoId: string
        query: string
        limit?: number
        hostId?: ExecutionHostId
        wakeWslDistro?: boolean
      }
    ) => {
      return searchBaseRefDetailsForRepo(store, args, { rejectOnFailure: true })
    }
  )

  ipc.handle(
    'projects:getMemberBaseRefDefault',
    async (
      _event,
      args: {
        projectId: string
        memberId: string
        hostId?: ExecutionHostId
        wakeWslDistro?: boolean
      }
    ): Promise<BaseRefDefaultResult> => {
      const target = resolveProjectGitMember(store, args)
      if (!target) {
        return { defaultBaseRef: null, remoteCount: 0 }
      }
      return readGuardedBaseRefDefault(
        target.path,
        target.git,
        args.wakeWslDistro === true,
        `member-base-ref-default:${args.projectId}:${args.memberId}`,
        broadcastWhenWslDistroRunning
      )
    }
  )

  ipc.handle(
    'projects:searchMemberBaseRefDetails',
    async (
      _event,
      args: {
        projectId: string
        memberId: string
        query: string
        limit?: number
        hostId?: ExecutionHostId
        wakeWslDistro?: boolean
      }
    ): Promise<BaseRefSearchResult[]> => {
      const requestedLimit = args.limit ?? REPO_SEARCH_REFS_DEFAULT_LIMIT
      if (!isRepoSearchRefsRequestLimit(requestedLimit)) {
        return []
      }
      const target = resolveProjectGitMember(store, args)
      if (!target) {
        return []
      }
      const limit = clampRepoSearchRefsLimit(requestedLimit)
      const wslDistro = target.git.wslDistro ?? wslGitRuntimeDistro(target.path) ?? undefined
      return guardWslUncPathAccess(
        target.path,
        () =>
          searchBaseRefDetails(target.path, args.query, limit, true, target.git, {
            rejectOnFailure: true
          }),
        { wake: args.wakeWslDistro === true, wslDistro }
      )
    }
  )
}

async function readGuardedBaseRefDefault(
  repoPath: string,
  git: ReturnType<typeof getProjectRuntimeReadGitOptions>,
  wake: boolean,
  refusalKey: string,
  broadcastWhenWslDistroRunning?: (distro: string, key: string) => void
): Promise<BaseRefDefaultResult> {
  // Opening Settings or a picker must not start a stopped distro; Retry wakes it explicitly.
  const wslDistro = git.wslDistro ?? wslGitRuntimeDistro(repoPath) ?? undefined
  const blocked = wake ? null : await blockedWslDistroForPath(repoPath, wslDistro)
  if (blocked?.state === 'offline' || (wake && wslBridgeOfflineSubjectOfPath(repoPath))) {
    // An offline bridge project: nothing to wait for, so no running-distro poll.
    return { defaultBaseRef: null, remoteCount: 0 }
  }
  if (blocked) {
    broadcastWhenWslDistroRunning?.(blocked.distro, refusalKey)
    return {
      defaultBaseRef: null,
      remoteCount: 0,
      refusedWslDistro: blocked.distro,
      refusedWslDistroState: blocked.state
    }
  }
  const [defaultBaseRef, remoteCount] = await guardWslUncPathAccess(
    repoPath,
    () => Promise.all([getBaseRefDefault(repoPath, git), getRemoteCount(repoPath, git)]),
    { wake, wslDistro }
  )
  return { defaultBaseRef, remoteCount }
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

type ProjectGitMemberTarget = {
  path: string
  git: ReturnType<typeof getProjectRuntimeReadGitOptions>
}

function resolveProjectGitMember(
  store: Store,
  args: { projectId: string; memberId: string; hostId?: ExecutionHostId }
): ProjectGitMemberTarget | null {
  // Local IPC only queries repositories on this host; remote hosts use runtime RPC or manual input.
  if (args.hostId && args.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const project = store.getProjects().find((entry) => entry.id === args.projectId)
  const member = project?.members?.find(
    (entry) => entry.id === args.memberId && entry.kind === 'git'
  )
  if (!member) {
    return null
  }
  if (member.repoId) {
    const registered = getRepoForExecutionHost(store, member.repoId, LOCAL_EXECUTION_HOST_ID)
    if (registered) {
      if (
        isFolderRepo(registered) ||
        !isRepoOnCatalogHost(registered) ||
        getRepoRoutingConnectionId(registered)
      ) {
        return null
      }
      return {
        path: registered.path,
        git: getProjectRuntimeReadGitOptions(store, registered)
      }
    }
    // Never fall back to sourcePath when the linked repo belongs to another host.
    if (
      store.getRepo(member.repoId) ||
      store.getRepos().some((entry) => entry.id === member.repoId)
    ) {
      return null
    }
  }
  if (
    !member.sourcePath ||
    (member.sourceHostId && member.sourceHostId !== LOCAL_EXECUTION_HOST_ID)
  ) {
    return null
  }
  return { path: member.sourcePath, git: {} }
}
