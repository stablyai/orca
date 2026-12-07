import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { resolveWorktreeOperationRouteResult } from '@/lib/workspace/ownership/worktree-operation-route'
import { useAppStore } from '@/store/index'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

type AppStoreSnapshot = ReturnType<typeof useAppStore.getState>

type PendingWorktreeHookCommandDelivery = {
  worktreeId: string
  executionHostId?: ExecutionHostId
  deliver: (state: AppStoreSnapshot, firstTerminalTabId: string) => void
}

function deliveryKey(worktreeId: string, executionHostId?: ExecutionHostId): string {
  return executionHostId ? `${executionHostId}\0${worktreeId}` : worktreeId
}

/** A paired server's rows may carry only its environment, or an SSH host it proxies; both are still that server. */
function routeReachesHost(
  route: { executionHostId: ExecutionHostId | null; runtimeEnvironmentId: string | null },
  executionHostId: ExecutionHostId
): boolean {
  if (route.executionHostId === executionHostId) {
    return true
  }
  const host = parseExecutionHostId(executionHostId)
  return host?.kind === 'runtime' && route.runtimeEnvironmentId === host.environmentId
}

// Hold deliveries until the first asynchronously mirrored terminal; queue multiple entries per workspace so hook commands and agent seeds coexist. Subscribe only while pending.
const pendingHookCommandDeliveries = new Map<string, PendingWorktreeHookCommandDelivery[]>()
let unsubscribePendingHookCommandDeliveries: (() => void) | null = null

export function queueHookCommandsForFirstWorktreeTab(
  delivery: PendingWorktreeHookCommandDelivery
): void {
  const key = deliveryKey(delivery.worktreeId, delivery.executionHostId)
  const queued = pendingHookCommandDeliveries.get(key)
  if (queued) {
    queued.push(delivery)
  } else {
    pendingHookCommandDeliveries.set(key, [delivery])
  }
  ensurePendingHookCommandSubscription()
  flushPendingHookCommandDeliveries()
}

export function resetHookCommandDelayedDeliveryForTests(): void {
  pendingHookCommandDeliveries.clear()
  unsubscribePendingHookCommandDeliveries?.()
  unsubscribePendingHookCommandDeliveries = null
}

function ensurePendingHookCommandSubscription(): void {
  if (unsubscribePendingHookCommandDeliveries) {
    return
  }
  const initial = useAppStore.getState()
  // Track references so unrelated PTY/status writes cannot rescan all pending runtime workspaces.
  let previousTabsByWorktree = initial.tabsByWorktree
  let previousWorktreesByRepo = selectWorktreesByRepo(initial)
  let previousDetectedWorktreesByRepo = selectDetectedWorktreesByRepo(initial)
  let previousFolderWorkspaces = selectFolderWorkspaces(initial)
  let previousWorktreeLookup = initial.getKnownWorktreeById
  let previousActiveWorktreeId = initial.activeWorktreeId
  let previousActiveWorkspaceExecutionHostId = initial.activeWorkspaceExecutionHostId
  let previousRepos = initial.repos
  let previousProjectGroups = initial.projectGroups
  let previousRuntimeEnvironments = initial.runtimeEnvironments
  let previousRuntimeEnvironmentCatalogHydrated = initial.runtimeEnvironmentCatalogHydrated
  unsubscribePendingHookCommandDeliveries = useAppStore.subscribe((state) => {
    // Only these slices/adapter lookup can change workspace existence, route ownership, or first-tab availability.
    if (
      state.tabsByWorktree === previousTabsByWorktree &&
      selectWorktreesByRepo(state) === previousWorktreesByRepo &&
      selectDetectedWorktreesByRepo(state) === previousDetectedWorktreesByRepo &&
      selectFolderWorkspaces(state) === previousFolderWorkspaces &&
      state.getKnownWorktreeById === previousWorktreeLookup &&
      state.activeWorktreeId === previousActiveWorktreeId &&
      state.activeWorkspaceExecutionHostId === previousActiveWorkspaceExecutionHostId &&
      state.repos === previousRepos &&
      state.projectGroups === previousProjectGroups &&
      state.runtimeEnvironments === previousRuntimeEnvironments &&
      state.runtimeEnvironmentCatalogHydrated === previousRuntimeEnvironmentCatalogHydrated
    ) {
      return
    }
    previousTabsByWorktree = state.tabsByWorktree
    previousWorktreesByRepo = selectWorktreesByRepo(state)
    previousDetectedWorktreesByRepo = selectDetectedWorktreesByRepo(state)
    previousFolderWorkspaces = selectFolderWorkspaces(state)
    previousWorktreeLookup = state.getKnownWorktreeById
    previousActiveWorktreeId = state.activeWorktreeId
    previousActiveWorkspaceExecutionHostId = state.activeWorkspaceExecutionHostId
    previousRepos = state.repos
    previousProjectGroups = state.projectGroups
    previousRuntimeEnvironments = state.runtimeEnvironments
    previousRuntimeEnvironmentCatalogHydrated = state.runtimeEnvironmentCatalogHydrated
    flushPendingHookCommandDeliveries()
  })
}

function stopPendingHookCommandSubscriptionIfIdle(): void {
  if (pendingHookCommandDeliveries.size > 0 || !unsubscribePendingHookCommandDeliveries) {
    return
  }
  unsubscribePendingHookCommandDeliveries()
  unsubscribePendingHookCommandDeliveries = null
}

function flushPendingHookCommandDeliveries(): void {
  const state = useAppStore.getState()
  for (const [key, deliveries] of pendingHookCommandDeliveries) {
    const first = deliveries[0]
    if (!first) {
      pendingHookCommandDeliveries.delete(key)
      continue
    }
    const { worktreeId, executionHostId } = first
    const knownWorktree = executionHostId
      ? state.getKnownWorktreeById(worktreeId, executionHostId)
      : state.getKnownWorktreeById(worktreeId)
    if (!knownWorktree) {
      pendingHookCommandDeliveries.delete(key)
      continue
    }
    // Never deliver a paired/remote host's queued setup command into a local or different-host terminal.
    if (executionHostId && executionHostId !== 'local') {
      const route = resolveWorktreeOperationRouteResult(state, worktreeId)
      if (route.kind !== 'resolved' || !routeReachesHost(route.route, executionHostId)) {
        continue
      }
    }
    const firstTerminalTabId = state.tabsByWorktree[worktreeId]?.[0]?.id
    if (!firstTerminalTabId) {
      continue
    }
    // Remove before calling deliver: synchronous store writes can re-enter this subscription.
    pendingHookCommandDeliveries.delete(key)
    for (const delivery of deliveries) {
      delivery.deliver(state, firstTerminalTabId)
    }
  }
  stopPendingHookCommandSubscriptionIfIdle()
}
