import { useEffect } from 'react'
import { AppState } from 'react-native'
import { setBackgroundKeepAlive } from '../transport/connection/background-keep-alive'
import { useRpcClientContext } from '../transport/connection/client-context'
import { loadHostCatalog } from '../host-catalog/host-store'
import type { RpcClientContextValue } from '../transport/connection/rpc-client-context-contract'
import { WorktreeCatalogSnapshotClient } from '../worktree/catalog/worktree-catalog-snapshot-client'
import {
  ServerRowSnapshots,
  fetchServerWorkspaces
} from '../worktree/execution-hosts/server-workspaces'
import { loadNotificationDeliveryPreferences } from '../notifications/delivery-policy/notification-delivery-preferences'
import { loadPushNotificationsEnabled } from '../storage/preferences'
import type { LiveAlertsNativeAdapter } from './live-alert-types'
import { LiveAlertsController, startLiveAlertsController } from './live-alerts-controller'
import type { FetchHostRows } from './live-alerts-host-poller'
import { releaseLiveAlertsKeepAlive } from './live-alerts-keepalive-task'
import { liveAlertsNative } from './live-alerts-native'
import {
  loadLiveAlertsPreferences,
  subscribeLiveAlertsPreferences
} from './live-alerts-preferences'

/**
 * One snapshot client per host, so `afterSnapshotId` keeps unchanged replies small. A paired
 * desktop also relays the servers it reaches, whose workspaces and agent rows live in a separate
 * catalog; without them an agent running on a relayed server would never start a Live Update.
 */
function createCatalogRowFetcher(): FetchHostRows {
  const snapshots = new Map<string, WorktreeCatalogSnapshotClient>()
  // The phone's own read of a paired host is exact, so relayed rows can use deltas too.
  const serverSnapshots = new ServerRowSnapshots(true)
  return async (client, hostId) => {
    const snapshot = snapshots.get(hostId) ?? new WorktreeCatalogSnapshotClient()
    snapshots.set(hostId, snapshot)
    const result = await snapshot.fetch(client, hostId)
    const desktopRows = result.kind === 'response' ? snapshot.admit(result.pending) : null
    const relayed = await fetchServerWorkspaces(client, serverSnapshots).catch(() => null)
    if (!relayed) {
      return desktopRows
    }
    // A server this phone also pairs with directly answers under its own host id, so the paired
    // read already has it: keep only the relayed copies the desktop is still listing.
    const directHostIds = new Set([hostId])
    const hidden = new Set(relayed.hiddenHostIds)
    const relayedRows = relayed.hosts.flatMap((host, index) =>
      directHostIds.has(host.hostId) || hidden.has(host.hostId) ? [] : (relayed.rows[index] ?? [])
    )
    if (relayedRows.length === 0) {
      return desktopRows
    }
    return [...(desktopRows ?? []), ...relayedRows]
  }
}

function startLiveAlertsWatcher(
  native: LiveAlertsNativeAdapter,
  context: RpcClientContextValue
): () => void {
  const names = new Map<string, string>()
  const refreshNames = () => {
    void loadHostCatalog().then(
      (hosts) => {
        names.clear()
        for (const host of hosts) {
          names.set(host.id, host.personalName ?? host.name)
        }
      },
      () => {}
    )
  }
  refreshNames()
  const stopNames = context.subscribeAllHosts(refreshNames)
  // Push announces completion on its own, so the live card skips its final post when a completion
  // push is certain. Consent is stored separately from the delivery filters and defaults off, and
  // either filter can drop a completion, so all three must hold; otherwise the card is the only
  // signal the user gets and it posts.
  let pushEnabled = false
  const refreshPush = () => {
    void Promise.all([loadPushNotificationsEnabled(), loadNotificationDeliveryPreferences()]).then(
      ([consented, delivery]) => {
        pushEnabled =
          consented && !delivery.onlyWhenAgentNeedsInput && !delivery.onlyWhenDesktopAway
      },
      () => {
        // Unknown coverage: keep the final card rather than drop the only completion signal.
        pushEnabled = false
      }
    )
  }
  refreshPush()
  let keepAlive = false
  const controller = new LiveAlertsController({
    now: () => Date.now(),
    fetchRows: createCatalogRowFetcher(),
    listClients: () => context.getAllClients(),
    isConnected: (hostId) => context.getState(hostId) === 'connected',
    hostName: (hostId) => names.get(hostId) ?? 'Desktop',
    isForeground: () => AppState.currentState === 'active',
    isPushEnabled: () => pushEnabled,
    // The capability is cached by the adapter's own try/catch, so a resume re-reads the platform.
    canPostNotifications: () => native.capabilities()?.notificationsEnabled === true,
    native,
    setKeepAlive: (active) => {
      setBackgroundKeepAlive(active)
      // The module ends its headless task with the service; settle the JS side of it too.
      if (keepAlive && !active) {
        releaseLiveAlertsKeepAlive()
      }
      keepAlive = active
    }
  })
  const stopController = startLiveAlertsController(controller, {
    scheduleRepeating: (run, intervalMs) => {
      const timer = setInterval(run, intervalMs)
      return () => clearInterval(timer)
    },
    subscribeAppActive: (onActive, onResume) => {
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') {
          // Delivery preferences and notification access are set on other screens.
          refreshPush()
          onResume()
          onActive()
        }
      })
      return () => subscription.remove()
    },
    subscribeNativeTick: (onTick) =>
      native.subscribeTick(() => {
        // The service cannot be timed out by the platform, so it needs its own proof of life.
        native.heartbeat()
        onTick()
      }),
    subscribeDismissed: (onDismissed) => native.subscribeDismissed(onDismissed),
    subscribePreferences: subscribeLiveAlertsPreferences,
    loadPreferences: loadLiveAlertsPreferences
  })
  return () => {
    stopController()
    stopNames()
    releaseLiveAlertsKeepAlive()
  }
}

function ActiveLiveAlertsWatcher({ native }: { native: LiveAlertsNativeAdapter }): null {
  const context = useRpcClientContext()
  useEffect(() => startLiveAlertsWatcher(native, context), [native, context])
  return null
}

/**
 * Keeps the Android live agent notification in step with the agents on the hosts the app is
 * connected to. Renders nothing; off Android it doesn't touch the RPC context at all.
 */
export function LiveAlertsWatcher() {
  return liveAlertsNative ? <ActiveLiveAlertsWatcher native={liveAlertsNative} /> : null
}
