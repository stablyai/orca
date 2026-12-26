import type { SshConnectionState } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { toastSshHostMoveRefused } from '@/hooks/ipc-events/direct-ssh/ssh-managed-server-refusal-toast'
import { useAppStore } from '@/store/index'
import {
  sshRepoIdsOnServer,
  withoutConvertedSshHostRows
} from '@/store/repos/converted-ssh-host-rows'
import { rekeyWorktreeVisitHost } from '@/lib/workspace/activation/worktree-visit-recency'
import { preserveConvertedSshBrowserPages } from '@/store/repos/converted-ssh-browser-pages'
import {
  fetchServerWorktrees,
  linkedServerRepoIds,
  rehomeActiveWorkspaceWhenKnown,
  type HostServer
} from './converted-ssh-active-workspace'

type ManagedServerStatus = SshConnectionState['managedServer']

export function applySshManagedServerTransition(
  targetId: string,
  previous: ManagedServerStatus,
  {
    managedServer: next,
    unmovedProjectsServerId
  }: Pick<SshConnectionState, 'managedServer' | 'unmovedProjectsServerId'>
): void {
  const environmentId = next?.kind === 'managed' ? next.environmentId : unmovedProjectsServerId
  if (
    environmentId &&
    (next?.kind === 'managed' || (next?.kind === 'relay' && next.reason === 'source_changed'))
  ) {
    // Starts and wakes keep the same owner; only a new server, a move or a failed load needs a refresh.
    const current = catalogLoadByTarget.get(targetId)
    const holdsUnmoved = unmovedProjectsServerId === environmentId
    if (current?.environmentId !== environmentId || current.holdsUnmoved !== holdsUnmoved) {
      const linked = next.kind === 'managed' ? (next.linked ?? []) : []
      startManagedServerCatalogLoad(targetId, { environmentId, holdsUnmoved, linked })
    } else if (current.pending && previous?.kind !== 'managed') {
      // Why: a reconnect during a doomed read must not be lost; replay it once if that read fails.
      current.reconnectedWhilePending = true
    }
    return
  }
  if (next?.kind === 'relay') {
    catalogLoadByTarget.delete(targetId)
  }
  remountBridgedTabsOnce(targetId, next)
  if (
    next?.kind === 'relay' &&
    next.reason === 'refused' &&
    !(
      previous?.kind === 'relay' &&
      previous.reason === 'refused' &&
      previous.detail === next.detail
    )
  ) {
    toastSshHostMoveRefused(targetId, next)
  }
}

// Why not `previous`: a connect reply can write the bridged status into the store before its push.
const bridgedTargetsRemounted = new Set<string>()

/** COMPAT(legacy-relay-bridge): panes that mounted inert before the connect now reattach. */
function remountBridgedTabsOnce(targetId: string, next: ManagedServerStatus): void {
  if (!(next?.kind === 'relay' && next.bridged)) {
    bridgedTargetsRemounted.delete(targetId)
    return
  }
  if (bridgedTargetsRemounted.has(targetId)) {
    return
  }
  bridgedTargetsRemounted.add(targetId)
  // Load panes lazily because module import itself subscribes to the bridge.
  void import('@/store/terminals/pty/legacy-relay-bridge-panes').then(
    ({ legacyRelayBridgedTabIds }) => {
      const store = useAppStore.getState()
      for (const tabId of legacyRelayBridgedTabIds(targetId)) {
        store.remountTerminalTabForRecovery(tabId)
      }
    }
  )
}

type CatalogLoad = HostServer & {
  pending: boolean
  reconnectedWhilePending: boolean
}

const catalogLoadByTarget = new Map<string, CatalogLoad>()

function startManagedServerCatalogLoad(targetId: string, server: HostServer): void {
  const load: CatalogLoad = { ...server, pending: true, reconnectedWhilePending: false }
  catalogLoadByTarget.set(targetId, load)
  void loadManagedServerCatalogs(targetId, load).then(
    () => {
      load.pending = false
    },
    (error: unknown) => {
      load.pending = false
      console.warn('[ssh] Could not load the managed server catalogs:', error)
      // Why: relay fallback and server replacement swap the record, which drops any replay.
      if (catalogLoadByTarget.get(targetId) !== load) {
        return
      }
      catalogLoadByTarget.delete(targetId)
      if (load.reconnectedWhilePending) {
        startManagedServerCatalogLoad(targetId, server)
      }
    }
  )
}

async function loadManagedServerCatalogs(targetId: string, load: CatalogLoad): Promise<void> {
  const { environmentId, holdsUnmoved } = load
  const isCurrent = (): boolean => catalogLoadByTarget.get(targetId) === load
  // Pin existing desktop pages before the catalogs change their workspace owner.
  useAppStore.setState((state) => {
    const browserPagesByWorkspace = preserveConvertedSshBrowserPages(state, targetId)
    return browserPagesByWorkspace === state.browserPagesByWorkspace
      ? state
      : { browserPagesByWorkspace }
  })
  const store = useAppStore.getState()
  // Conversion must refresh the server catalog too because host badges read its names.
  const environments = await window.api.runtimeEnvironments.list()
  if (!isCurrent()) {
    return
  }
  store.setRuntimeEnvironments(environments)
  void store.refreshRuntimeEnvironmentStatus(environmentId, undefined, { force: true })
  // Refresh local catalogs to remove relay-era rows main now hides.
  for (const runtimeEnvironmentId of [null, environmentId]) {
    const options = { runtimeEnvironmentId, throwOnError: true }
    await store.fetchRepos(options)
    if (!isCurrent()) {
      return
    }
    // Why groups before folders: folder workspaces are owned through their project groups.
    await store.fetchProjectGroups(options)
    if (!isCurrent()) {
      return
    }
    await store.fetchFolderWorkspaces(options)
    if (!isCurrent()) {
      return
    }
  }
  // Why gated: startup runs its own scan once every host's catalog is in.
  if (useAppStore.getState().startupWorktreeRefreshCompleted) {
    await fetchServerWorktrees(environmentId)
  }
  if (!isCurrent()) {
    return
  }
  // Read before the source rows go: a linked project keeps the server's id, not this desktop's.
  const linkedRepoIds = linkedServerRepoIds(
    useAppStore.getState().repos,
    targetId,
    environmentId,
    load.linked
  )
  useAppStore.setState((state) => {
    const movedRepoIds = holdsUnmoved
      ? sshRepoIdsOnServer(state.repos, targetId, environmentId)
      : undefined
    const { [targetId]: _, ...otherServers } = state.serverByUnmovedSshHost
    // Move recency with server-owned workspaces or mount pruning drops it.
    const lastVisitedAtByWorktreeId = rekeyWorktreeVisitHost(
      state.lastVisitedAtByWorktreeId,
      toSshExecutionHostId(targetId),
      toRuntimeExecutionHostId(environmentId),
      movedRepoIds && ((worktreeId) => movedRepoIds.has(getRepoIdFromWorktreeId(worktreeId)))
    )
    return {
      ...withoutConvertedSshHostRows(state, targetId, movedRepoIds),
      serverByUnmovedSshHost: holdsUnmoved
        ? { ...otherServers, [targetId]: environmentId }
        : otherServers,
      // Every row went, also ones no move took, until startup reads the list again.
      ...(movedRepoIds ? {} : { startupLocalProjectsRead: false }),
      ...(lastVisitedAtByWorktreeId === state.lastVisitedAtByWorktreeId
        ? {}
        : { lastVisitedAtByWorktreeId })
    }
  })
  rehomeActiveWorkspaceWhenKnown(targetId, load, linkedRepoIds, isCurrent)
}
