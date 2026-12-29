import { includeUnwatchedWslHost } from '../wsl/host-lifecycle/wsl-host-service-instance'
import { BackendWindowVisibilityStateSchema } from '../../shared/backend/backend-window-host-contract'
import type { FanoutEventSource } from '../runtime/events/event-listener-fanout'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { bindAgentAwakeToHookStatus } from '../power/agent-awake-hook-status-binding'
import { AgentAwakeStatusLease } from '../power/agent-awake-status-lease'
import { installRepoMaintenanceIdleGate } from '../workspaces/catalog/repo-maintenance-idle-gate'
import type { Store } from '../persistence/loading-store/store'
import {
  disposeWorktreeBaseDirectoryWatchers,
  scheduleCurrentWorktreeBaseDirectoryWatcherSync,
  setWorktreeBaseDirectoryWatcherSyncContext
} from '../workspaces/watchers/base-directory/worktree-base-directory-watcher'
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
  registrar: Pick<FanoutEventSource, 'on'> & Partial<Pick<FanoutEventSource, 'removeListener'>>,
  rewatchMountedPaths: (paths: ReadonlySet<string>) => void
) {
  let live = false
  let visible = false
  let lastFocusRank = -1
  let battery = true
  let closing = Promise.resolve()
  let disposed = false
  let postpone: (() => void) | undefined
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
  let auto = false
  const onWslState = (_event: unknown, _shown: unknown, watch: unknown): void => {
    auto = watch === true
  }
  registrar.on('wsl:desktopState', onWslState)
  const getActiveAgentWorktreeIds = () =>
    includeUnwatchedWslHost(lease.listActiveMaintenanceWorktreeIds(), auto)
  const stopMaintenance = installRepoMaintenanceIdleGate({
    isQuitting: () => disposed || !visible,
    isOnBatteryPower: () => battery,
    subscribeBattery(listener) {
      postpone = listener
      return () => {
        postpone = undefined
      }
    },
    getWorkingAgentCount: () => getActiveAgentWorktreeIds().length,
    getActiveAgentWorktreeIds,
    getRepoPathById: (id) => store.getRepo(id)?.path,
    isShallowRepackEnabled: () => store.getSettings().experimentalShallowCloneRepack === true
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
    // The queue can fold a blur and return into a single focused table.
    let focusRank = -1
    for (const row of next.windows) {
      if (row.focused) {
        focusRank = Math.max(focusRank, row.focusRank ?? row.windowId)
      }
    }
    if (next.focused && (focusRank === -1 || focusRank !== lastFocusRank)) {
      notifyMainWindowFocused()
    }
    lastFocusRank = focusRank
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
      registrar.removeListener?.('wsl:desktopState', onWslState)
      stopAgentActivity()
      lease.dispose()
      await Promise.all([closing, stopMaintenance(), disposeWorktreeBaseDirectoryWatchers()])
    }
  }
}
