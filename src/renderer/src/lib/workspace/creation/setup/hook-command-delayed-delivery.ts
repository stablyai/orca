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

/** Everything the flush reads: workspace existence, first-tab availability, and every route-ownership input. */
function pendingHookCommandInputsChanged(state: AppStoreSnapshot, prev: AppStoreSnapshot): boolean {
  return (
    state.tabsByWorktree !== prev.tabsByWorktree ||
    selectWorktreesByRepo(state) !== selectWorktreesByRepo(prev) ||
    selectDetectedWorktreesByRepo(state) !== selectDetectedWorktreesByRepo(prev) ||
    selectFolderWorkspaces(state) !== selectFolderWorkspaces(prev) ||
    state.getKnownWorktreeById !== prev.getKnownWorktreeById ||
    state.activeWorktreeId !== prev.activeWorktreeId ||
    state.activeWorkspaceExecutionHostId !== prev.activeWorkspaceExecutionHostId ||
    state.repos !== prev.repos ||
    state.projectGroups !== prev.projectGroups ||
    state.runtimeEnvironments !== prev.runtimeEnvironments ||
    state.runtimeEnvironmentCatalogHydrated !== prev.runtimeEnvironmentCatalogHydrated ||
    state.restoredRuntimeHostIdByWorkspaceSessionKey !==
      prev.restoredRuntimeHostIdByWorkspaceSessionKey
  )
}

function ensurePendingHookCommandSubscription(): void {
  if (unsubscribePendingHookCommandDeliveries) {
    return
  }
  // Compare references so unrelated PTY/status writes cannot rescan all pending runtime workspaces.
  unsubscribePendingHookCommandDeliveries = useAppStore.subscribe((state, prev) => {
    if (pendingHookCommandInputsChanged(state, prev)) {
      flushPendingHookCommandDeliveries()
    }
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
