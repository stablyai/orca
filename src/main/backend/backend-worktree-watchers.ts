import { createNoopWindowOwnershipPorts } from '../runtime/window-ownership/window-ownership-validation'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { broadcastToFullWindowsOrFallback } from '../host/full-window-broadcast-port'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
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

const windowState = lazyZodSchema(() =>
  z.object({
    live: z.boolean(),
    workspaceKeys: z.array(z.string()).default([]),
    unregisteredWorkspaceKey: z.string().optional(),
    reconnected: z.boolean().optional(),
    visible: z.boolean(),
    focused: z.boolean(),
    battery: z.boolean()
  })
)

export function installBackendWorktreeWatchers(
  store: Store,
  runtime: OrcaRuntimeService,
  reconcile: () => Promise<void>,
  registrar: AgentHookIpcRegistrar,
  rewatchMountedPaths: (paths: ReadonlySet<string>) => void
) {
  let workspaceKeys = new Set<string>()
  const defaults = createNoopWindowOwnershipPorts().windows
  const isLive = (key: string) => defaults.isLive(key) || workspaceKeys.has(key)
  const waiting = new Map<string, () => void>()
  runtime.windowOwnership.setPorts({
    windows: {
      ...defaults,
      isLive,
      isReady: (key) =>
        defaults.isReady(key) || (workspaceKeys.has(key) && runtime.hasLayoutSubscription(key)),
      listRegisteredWindowKeys: () => [...defaults.listRegisteredWindowKeys(), ...workspaceKeys],
      broadcastChanged: (snapshot) => {
        broadcastToFullWindowsOrFallback(null, 'ownership:changed', snapshot)
      },
      waitUntilReady: (key, timeout) =>
        new Promise<boolean>((resolve) => {
          if (!isLive(key)) {
            resolve(false)
            return
          }
          const finish = (ready: boolean) => {
            clearTimeout(timer)
            unsubscribe()
            waiting.delete(key)
            resolve(ready)
          }
          const unsubscribe = runtime.onLayoutSubscriptionReady((ready) => {
            if (ready === key) {
              finish(isLive(key))
            }
          })
          const timer = setTimeout(() => finish(false), timeout)
          timer.unref?.()
          waiting.set(key, () => finish(false))
        })
    }
  })
  let live = false
  let visible = false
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
    getRepoPathById: (id) => store.getRepo(id)?.path
  })
  registrar.on('window:visibility', (_event, payload: unknown) => {
    const next = windowState.parse(payload)
    const previous = workspaceKeys
    workspaceKeys = new Set(next.workspaceKeys)
    const closedKey = next.unregisteredWorkspaceKey
    if (closedKey) {
      previous.add(closedKey)
    }
    for (const key of previous) {
      if (key === closedKey || !workspaceKeys.has(key)) {
        waiting.get(key)?.()
        const release =
          key === closedKey
            ? runtime.windowOwnership.handleWindowUnregistered(key)
            : runtime.windowOwnership.handleWindowRendererGone(key)
        void release.catch((error) => console.warn('[worktrees] Window release failed', error))
      }
    }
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
  })
  return {
    hasLiveWindow: () => live,
    async dispose() {
      disposed = true
      workspaceKeys.clear()
      for (const cancel of waiting.values()) {
        cancel()
      }
      runtime.windowOwnership.setPorts({ windows: defaults })
      live = false
      registrar.removeAllListeners?.('window:visibility')
      stopAgentActivity()
      lease.dispose()
      await Promise.all([closing, stopMaintenance(), disposeWorktreeBaseDirectoryWatchers()])
    }
  }
}
