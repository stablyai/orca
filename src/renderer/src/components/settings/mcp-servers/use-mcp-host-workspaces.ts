// The workspaces a server's checklist names on a host: its repos by repo id, its folder workspaces as
// `folder:<id>`. Never a worktree, so a choice holds for every worktree of a repo.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import type { AppState } from '@/store/types'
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
import { subscribeToBotCatalog, useBots, useBotsEnabled } from '@/lib/bot-catalog'
import {
  readBotHostListFailed,
  readBotHostListed,
  readBotHostState
} from '@/lib/bot-catalog-snapshot'
import { isHome } from '../../../../../shared/bots/bot-homes'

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

export function useMcpHostWorkspaces(target: RuntimeClientTarget): McpHostWorkspace[] {
  const hostId = getRuntimeTargetHostId(target)
  const repos = useUserManagedRepos()
  const folders = useAppStore(selectFolderWorkspaces)
  const bots = useBots()
  const botsPending = useBotHomesPending(hostId)
  return useMemo(
    () => [
      ...repos
        // Nested SSH repos drop host MCP servers at launch, so omit them from host switches.
        .filter((repo) => !repo.connectionId && getRepoExecutionHostId(repo) === hostId)
        .map((repo): McpHostWorkspace => ({
          key: repo.id,
          name: repo.displayName,
          kind: isFolderRepo(repo) ? 'folder' : 'repo'
        })),
      // A folder can't be told from a bot's home until that host lists its bots, so hold the rows.
      ...(botsPending ? [] : folders)
        // A bot's sessions read only "later" (session-mcp-launch.ts), so its home row would do nothing
        // there. A terminal opened in the home still applies an older saved entry, but this list can no
        // longer make one.
        .filter(
          (folder) =>
            !folder.isArchived && getRepoExecutionHostId(folder) === hostId && !isHome(folder, bots)
        )
        .map((folder): McpHostWorkspace => ({
          key: folderWorkspaceKey(folder.id),
          name: folder.name,
          kind: 'folder'
        }))
    ],
    [repos, folders, hostId, bots, botsPending]
  )
}

/** True until this machine's repo and folder lists have both answered; empty lists count as answered. */
export function useMcpHostWorkspacesLoading(target: RuntimeClientTarget): boolean {
  const hostId = getRuntimeTargetHostId(target)
  const botsPending = useBotHomesPending(hostId)
  // Why not the current connection: rows outlive a reconnect, and a refetch that fails after one would lock the toggle for good.
  const catalogsPending = useAppStore(
    (state) => selectMcpHostCatalogFlags(state, hostId) !== CATALOGS_READY
  )
  return catalogsPending || botsPending
}

/** A home row is known only once that host's bot list answers; before it, the row would look plain. */
function useBotHomesPending(hostId: ExecutionHostId): boolean {
  const botsEnabled = useBotsEnabled()
  return useSyncExternalStore(
    subscribeToBotCatalog,
    () => botsEnabled && botsListPending(hostId),
    () => false
  )
}

/** A live host whose bot list is still out; offline ones never answer, so they never hold the list back. */
function botsListPending(hostId: ExecutionHostId): boolean {
  return (
    readBotHostState(hostId) === 'live' &&
    !readBotHostListed(hostId) &&
    !readBotHostListFailed(hostId)
  )
}

export type McpHostWorkspacesCatalogState = {
  loading: boolean
  retrying: boolean
  canRetry: boolean
  retry: () => void
}

/**
 * Tracks a host's repo and folder catalog readiness, runs one bounded refresh for missing catalogs
 * on page entry, and exposes a manual retry if that attempt fails.
 */
export function useMcpHostWorkspacesCatalog(
  target: RuntimeClientTarget
): McpHostWorkspacesCatalogState {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const hostId = getRuntimeTargetHostId(target)
  const flags = useAppStore((state) => selectMcpHostCatalogFlags(state, hostId))
  const removed = (flags & READY_REMOVED) !== 0
  const botHomesPending = useBotHomesPending(hostId)
  // The checklist this feeds must wait for the bot homes too, or a home row can be saved before it is known.
  const loading = flags !== CATALOGS_READY || (!removed && botHomesPending)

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
      if ((currentFlags & READY_REMOVED) !== 0 || currentFlags === CATALOGS_READY) {
        return
      }
      const tasks: Promise<unknown>[] = []
      if ((currentFlags & READY_REPOS) === 0) {
        tasks.push(
          environmentId === null
            ? store.fetchRepos({ runtimeEnvironmentId: null })
            : store.fetchRuntimeEnvironmentRepos(environmentId)
        )
      }
      if ((currentFlags & READY_FOLDERS) === 0) {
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
    [environmentId, hostId]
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
