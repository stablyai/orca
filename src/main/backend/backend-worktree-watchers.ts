import { BackendWindowVisibilityStateSchema } from '../../shared/backend/backend-window-host-contract'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { bindAgentAwakeToHookStatus } from '../power/agent-awake-hook-status-binding'
import { AgentAwakeStatusLease } from '../power/agent-awake-status-lease'
import { installRepoMaintenanceIdleGate } from '../workspaces/catalog/repo-maintenance-idle-gate'
import type { Store } from '../persistence/loading-store/store'
import {
  disposeWorktreeBaseDirectoryWatchers,
  scheduleCurrentWorktreeBaseDirectoryWatcherSync,
  setWorktreeBaseDirectoryWatcherSyncContext
} from '../ipc/worktrees/creation/worktree-base-directory-watcher'
import {
  notifyMainWindowBecameVisible,
  notifyMainWindowFocused,
  notifyMainWindowHidden,
  onMainWindowBecameVisible,
  onMainWindowFocused,
  onMainWindowHidden
} from '../window/visibility/main-window-visibility'

function isWindowlessBackendLaunch(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.ORCA_BACKGROUND_LAUNCH === '1' || env.ORCA_ORCAD_SIDECAR === '1') {
    return true
  }
  return (
    env.ORCA_E2E_FOREGROUND !== '1' && env.ORCA_E2E_HEADLESS === '1' && env.ORCA_E2E_HEADFUL !== '1'
  )
}

export function installBackendWorktreeWatchers(
  store: Store,
  reconcile: () => Promise<void>,
  registrar: AgentHookIpcRegistrar
) {
  let live = false
  let visible = false
  let battery = true
  let closing = Promise.resolve()
  let disposed = false
  let postpone: (() => void) | undefined
  const rewatchMountedPaths = (paths: ReadonlySet<string>): void => {
    void import('../ipc/filesystem/watchers/filesystem-watcher-local-subscription')
      .then(({ rewatchLocalRootAfterRemount }) =>
        Promise.all([...paths].map(rewatchLocalRootAfterRemount))
      )
      .catch((error) => console.warn('[worktrees] Remount rewatch failed', error))
  }
  const lease = new AgentAwakeStatusLease(Date.now, () => {})
  const stopAgentActivity = bindAgentAwakeToHookStatus(agentHookServer, {
    updateStatus(key, status) {
      if (status) {
        lease.renew(status)
      } else {
        lease.remove(key)
      }
    },
    observeStatusFreshness(status) {
      lease.renew(status)
    }
  })
  const stopMaintenance = installRepoMaintenanceIdleGate({
    isQuitting: () => disposed || !visible,
    isOnBatteryPower: () => battery,
    subscribeBattery(listener) {
      postpone = listener
      return () => {
        postpone = undefined
      }
    },
    getWorkingAgentCount: () => lease.countEligible(),
    getActiveAgentWorktreeIds: () => lease.listActiveMaintenanceWorktreeIds(),
    getRepoPathById: (id) => store.getRepo(id)?.path,
    isShallowRepackEnabled: () => store.getSettings().experimentalShallowCloneRepack === true,
    isPackIndexDuringMaintenanceEnabled: () =>
      store.getSettings().experimentalPackIndexDuringMaintenance === true
  })
  const onVisibility = (_event: unknown, payload: unknown): void => {
    if (disposed) {
      return
    }
    const next = BackendWindowVisibilityStateSchema.parse(payload)
    if (next.reconnected && next.live) {
      void reconcile().catch((error) => console.warn('[worktrees] Reconnect refresh failed', error))
    }
    const first = next.live && !live
    const closed = live && !next.live
    live = next.live
    if (!battery && next.battery) {
      postpone?.()
    }
    battery = next.battery
    if (first) {
      setWorktreeBaseDirectoryWatcherSyncContext(store, null, rewatchMountedPaths, {
        isWindowVisible: () => visible,
        onWindowBecameVisible: onMainWindowBecameVisible,
        onWindowFocused: onMainWindowFocused,
        onWindowHidden: onMainWindowHidden
      })
      scheduleCurrentWorktreeBaseDirectoryWatcherSync()
    }
    if (visible !== next.visible) {
      visible = next.visible
      if (visible) {
        notifyMainWindowBecameVisible()
      } else {
        notifyMainWindowHidden()
      }
    }
    if (next.focused) {
      notifyMainWindowFocused()
    }
    if (closed) {
      closing = Promise.all([closing, disposeWorktreeBaseDirectoryWatchers()]).then(() => {})
    }
  }
  registrar.on('window:visibility', onVisibility)
  return {
    hasLiveWindow: () => live,
    anyWindowVisible: () => !live || visible || isWindowlessBackendLaunch(),
    async dispose() {
      disposed = true
      live = false
      visible = false
      registrar.removeListener?.('window:visibility', onVisibility)
      stopAgentActivity()
      lease.dispose()
      await Promise.all([closing, stopMaintenance(), disposeWorktreeBaseDirectoryWatchers()])
    }
  }
}
