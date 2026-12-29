// The workspaces a server's checklist names on a host: its repos by repo id, its folder workspaces as
// `folder:<id>`. Never a worktree, so a choice holds for every worktree of a repo.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { pendingRuntimeRepoCatalogFetch } from '@/store/repos/repo-catalog-fencing'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import type { AppState } from '@/store/types'
import { useFoldersOnOffer } from '@/store/workspaces/catalog/folders-on-offer'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { isHostIdentityContinued } from '@/runtime/rpc/environment-revisions/host-identity-fence'
import { isRemovedRuntimeHostId } from '@/store/host-catalog/removed-runtime-host-rows'

export type McpHostWorkspace = { key: string; name: string; kind: 'repo' | 'folder' }

const READY_REMOVED = 1
const READY_REPOS = 2
const READY_FOLDERS = 4
const CATALOGS_READY = READY_REPOS | READY_FOLDERS

function selectMcpHostCatalogFlags(
  state: Pick<
    AppState,
    'repoCatalogByHost' | 'folderWorkspaceCatalogByHost' | 'removedRuntimeEnvironmentIds'
  >,
  hostId: ExecutionHostId
): number {
  if (isRemovedRuntimeHostId(hostId, state.removedRuntimeEnvironmentIds)) {
    return READY_REMOVED
  }
  const repoCatalog = state.repoCatalogByHost[hostId]
  const folderCatalog = state.folderWorkspaceCatalogByHost[hostId]
  return (
    (repoCatalog && isHostIdentityContinued(repoCatalog.identity) ? READY_REPOS : 0) |
    (folderCatalog && isHostIdentityContinued(folderCatalog.identity) ? READY_FOLDERS : 0)
  )
}

export function useMcpHostWorkspaces(
  target: RuntimeClientTarget,
  excludedKeys?: readonly string[]
): {
  workspaces: McpHostWorkspace[]
  /** Not offered, but a choice saved for one still counts: the thread can be reopened. */
  closedThreadKeys: string[]
} {
  const hostId = getRuntimeTargetHostId(target)
  const repos = useUserManagedRepos()
  const folders = useAppStore(selectFolderWorkspaces)
  const offered = useFoldersOnOffer()
  return useMemo(() => {
    const excluded = excludedKeys && excludedKeys.length > 0 ? new Set(excludedKeys) : null
    const hostFolders = folders.filter(
      (folder) =>
        !folder.isArchived &&
        getRepoExecutionHostId(folder) === hostId &&
        !excluded?.has(folderWorkspaceKey(folder.id))
    )
    const open = new Set(offered)
    const workspaces = [
      ...repos
        // Nested SSH repos drop host MCP servers at launch, so omit them from host switches.
        .filter((repo) => !repo.connectionId && getRepoExecutionHostId(repo) === hostId)
        .map((repo): McpHostWorkspace => ({
          key: repo.id,
          name: repo.displayName,
          kind: isFolderRepo(repo) ? 'folder' : 'repo'
        })),
      ...hostFolders
        .filter((folder) => open.has(folder))
        .map((folder): McpHostWorkspace => ({
          key: folderWorkspaceKey(folder.id),
          name: folder.name,
          kind: 'folder'
        }))
    ]
    return {
      workspaces,
      closedThreadKeys: hostFolders
        .filter((folder) => !open.has(folder))
        .map((folder) => folderWorkspaceKey(folder.id))
    }
  }, [repos, folders, offered, hostId, excludedKeys])
}

/** True until this machine's repo and folder lists have both answered; empty lists count as answered. */
export function useMcpHostWorkspacesLoading(target: RuntimeClientTarget): boolean {
  const hostId = getRuntimeTargetHostId(target)
  // Why not the current connection: rows outlive a reconnect, and a refetch that fails after one would lock the toggle for good.
  return useAppStore((state) => selectMcpHostCatalogFlags(state, hostId) !== CATALOGS_READY)
}

export type HostCatalogRefreshState = {
  loading: boolean
  retrying: boolean
  canRetry: boolean
  retry: () => void
}

/** A host's repo and folder catalogs, refreshed as useHostCatalogRefresh does. */
export function useMcpHostWorkspacesCatalog(target: RuntimeClientTarget): HostCatalogRefreshState {
  return useHostCatalogRefresh(target, CATALOGS_READY)
}

/** A host's project list alone, so its folder workspaces can't delay or fail it. */
export function useHostProjectsCatalog(target: RuntimeClientTarget): HostCatalogRefreshState {
  return useHostCatalogRefresh(target, READY_REPOS)
}

/**
 * Tracks the readiness of the host catalogs in `wanted`, runs one bounded refresh for missing ones
 * on page entry, and exposes a manual retry if that attempt fails.
 */
function useHostCatalogRefresh(
  target: RuntimeClientTarget,
  wanted: number
): HostCatalogRefreshState {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const hostId = getRuntimeTargetHostId(target)
  const flags = useAppStore((state) => selectMcpHostCatalogFlags(state, hostId))
  const removed = (flags & READY_REMOVED) !== 0
  const loading = (flags & wanted) !== wanted

  const [attempt, setAttempt] = useState<{
    hostId: ExecutionHostId
    active: boolean
    settled: boolean
  }>({ hostId, active: false, settled: false })
  const mountedRef = useRef(true)
  const requestIdRef = useRef(0)
  const activeRequestRef = useRef<{ hostId: ExecutionHostId; id: number } | null>(null)
  const attemptedHostRef = useRef<ExecutionHostId | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const refreshMissing = useCallback(
    (manual: boolean) => {
      if (activeRequestRef.current?.hostId === hostId) {
        return
      }
      const store = useAppStore.getState()
      const currentFlags = selectMcpHostCatalogFlags(store, hostId)
      if ((currentFlags & READY_REMOVED) !== 0) {
        return
      }
      const missing = wanted & ~currentFlags
      const tasks: Promise<unknown>[] = []
      if ((missing & READY_REPOS) !== 0) {
        tasks.push(
          environmentId === null
            ? store.fetchRepos({ runtimeEnvironmentId: null })
            : // Superseding a running read would drop the worktree discovery that follows it.
              (pendingRuntimeRepoCatalogFetch(useAppStore.getState, environmentId) ??
                store.fetchRuntimeEnvironmentRepos(environmentId))
        )
      }
      if ((missing & READY_FOLDERS) !== 0) {
        tasks.push(store.fetchFolderWorkspaces({ runtimeEnvironmentId: environmentId }))
      }
      if (tasks.length === 0) {
        return
      }
      const id = ++requestIdRef.current
      activeRequestRef.current = { hostId, id }
      // Why: Retry stays hidden through the first load and shows only once an attempt has finished.
      setAttempt((previous) => ({
        hostId,
        active: true,
        settled: manual && previous.hostId === hostId && previous.settled
      }))
      void Promise.allSettled(tasks).finally(() => {
        if (activeRequestRef.current?.id === id) {
          activeRequestRef.current = null
          if (mountedRef.current) {
            setAttempt({ hostId, active: false, settled: true })
          }
        }
      })
    },
    [environmentId, hostId, wanted]
  )
  const retry = useCallback(() => refreshMissing(true), [refreshMissing])

  useEffect(() => {
    if (activeRequestRef.current && activeRequestRef.current.hostId !== hostId) {
      activeRequestRef.current = null
    }
    if (!loading || removed) {
      attemptedHostRef.current = null
      return
    }
    if (attemptedHostRef.current === hostId) {
      return
    }
    attemptedHostRef.current = hostId
    refreshMissing(false)
  }, [hostId, loading, refreshMissing, removed])

  const current = attempt.hostId === hostId
  return {
    loading,
    retrying: current && attempt.active,
    canRetry: loading && !removed && current && attempt.settled,
    retry
  }
}
