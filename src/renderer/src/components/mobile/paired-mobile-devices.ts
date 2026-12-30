import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { onPairedServerChanged } from '@/lib/remote-pairing/paired-server-change'
import { createListenerSet } from '../../../../shared/collections/listener-set'

export type PairedMobileDevice = {
  deviceId: string
  name: string
  pairedAt: number
  lastSeenAt: number
  // The device's last sign-in used the older E2EE framing.
  usesLegacyEncryption?: boolean
  // Paired by an app from before single-use pairing codes.
  olderPairingMethod?: true
  // Opened this computer by signing in to its Orca account, not with a code.
  signedIn?: true
  // Short 4x4 uppercase hex SHA-256 fingerprint of the device's Ed25519 public key.
  keyFingerprint?: string
}

type PairedMobileDevicesSnapshot = {
  devices: readonly PairedMobileDevice[]
  loaded: boolean
  loading: boolean
  // Distinguish failed loading from a confirmed empty device list.
  error: boolean
}

type RefreshPairedMobileDevicesOptions = {
  force?: boolean
}

const EMPTY_SNAPSHOT: PairedMobileDevicesSnapshot = {
  devices: [],
  loaded: false,
  loading: false,
  error: false
}

let snapshot = EMPTY_SNAPSHOT
// Share device-list IPC across Sidebar, Mobile and Settings so simultaneous mounts do not fan out.
let activeRequest: {
  id: number
  promise: Promise<readonly PairedMobileDevice[]>
} | null = null
let latestRequestId = 0

const listeners = createListenerSet()

function publish(nextSnapshot: PairedMobileDevicesSnapshot): void {
  snapshot = nextSnapshot
  listeners.notify()
}

function getSnapshot(): PairedMobileDevicesSnapshot {
  return snapshot
}

// Return the current request or published devices when superseded, never data the cache already rejected.
function supersededResult():
  | Promise<readonly PairedMobileDevice[]>
  | readonly PairedMobileDevice[] {
  return activeRequest?.promise ?? snapshot.devices
}

export function getPairedMobileDevicesSnapshot(): readonly PairedMobileDevice[] {
  return snapshot.devices
}

export function replacePairedMobileDevices(devices: readonly PairedMobileDevice[]): void {
  latestRequestId += 1
  activeRequest = null
  publish({
    devices: [...devices],
    loaded: true,
    loading: false,
    error: false
  })
}

export function refreshPairedMobileDevices({
  force = false
}: RefreshPairedMobileDevicesOptions = {}): Promise<readonly PairedMobileDevice[]> {
  if (activeRequest && !force) {
    return activeRequest.promise
  }

  const requestId = latestRequestId + 1
  latestRequestId = requestId
  publish({ ...snapshot, loading: true })

  const promise = window.api.mobile
    .listDevices()
    .then((result) => {
      const devices = [...result.devices]
      if (requestId !== latestRequestId) {
        return supersededResult()
      }
      publish({
        devices,
        loaded: true,
        loading: false,
        error: false
      })
      return devices
    })
    .catch((error: unknown) => {
      if (requestId !== latestRequestId) {
        return supersededResult()
      }
      // Keep loaded true to prevent automatic retry loops; error allows explicit or reconnect recovery.
      publish({
        ...snapshot,
        loaded: true,
        loading: false,
        error: true
      })
      throw error
    })
    .finally(() => {
      if (activeRequest?.id === requestId) {
        activeRequest = null
      }
    })

  activeRequest = { id: requestId, promise }
  return promise
}

// A revoke removes descendants one save at a time; one trailing refresh reads the settled list.
const DEVICES_CHANGED_REFRESH_DELAY_MS = 150
let devicesChangedTimer: number | null = null
let unsubscribeDevicesChanged: (() => void) | null = null

function refreshAfterDevicesChanged(): void {
  if (devicesChangedTimer !== null) {
    window.clearTimeout(devicesChangedTimer)
  }
  devicesChangedTimer = window.setTimeout(() => {
    devicesChangedTimer = null
    // Force: an in-flight read may predate the change and would be reused otherwise.
    void refreshPairedMobileDevices({ force: true }).catch(() => {})
  }, DEVICES_CHANGED_REFRESH_DELAY_MS)
}

// Share one focus/online recovery listener so failed loads retry without polling or per-consumer IPC fan-out.
let enabledConsumerCount = 0

function recoverPairedMobileDevicesOnReconnect(): void {
  if (enabledConsumerCount > 0 && snapshot.error) {
    void refreshPairedMobileDevices({ force: true }).catch(() => {})
  }
}

function addRecoveryConsumer(): () => void {
  if (enabledConsumerCount === 0) {
    window.addEventListener('focus', recoverPairedMobileDevicesOnReconnect)
    window.addEventListener('online', recoverPairedMobileDevicesOnReconnect)
    // Pairings finish in main while the window may be hidden or unfocused, so focus-gated polling misses them.
    unsubscribeDevicesChanged = window.api.mobile.onDevicesChanged(refreshAfterDevicesChanged)
  }
  enabledConsumerCount += 1
  return () => {
    enabledConsumerCount -= 1
    if (enabledConsumerCount === 0) {
      removeRecoveryListeners()
    }
  }
}

function removeRecoveryListeners(): void {
  window.removeEventListener('focus', recoverPairedMobileDevicesOnReconnect)
  window.removeEventListener('online', recoverPairedMobileDevicesOnReconnect)
  unsubscribeDevicesChanged?.()
  unsubscribeDevicesChanged = null
  if (devicesChangedTimer !== null) {
    window.clearTimeout(devicesChangedTimer)
    devicesChangedTimer = null
  }
}

export function usePairedMobileDevices({
  enabled = true,
  refreshOnMount = true
}: {
  enabled?: boolean
  refreshOnMount?: boolean
} = {}): {
  devices: readonly PairedMobileDevice[]
  loaded: boolean
  loading: boolean
  error: boolean
  hasPairedDevice: boolean
  refresh: typeof refreshPairedMobileDevices
} {
  const currentSnapshot = useSyncExternalStore(listeners.subscribe, getSnapshot, getSnapshot)
  const refresh = useCallback(
    (options?: RefreshPairedMobileDevicesOptions) => refreshPairedMobileDevices(options),
    []
  )

  useEffect(() => {
    if (!enabled || !refreshOnMount || currentSnapshot.loaded || currentSnapshot.loading) {
      return
    }
    void refreshPairedMobileDevices().catch(() => {
      // Callers that need visible error handling perform explicit refreshes.
    })
  }, [currentSnapshot.loaded, currentSnapshot.loading, enabled, refreshOnMount])

  // Register recovery while mounted because loaded-gated effects cannot retry failed loads without looping.
  useEffect(() => {
    if (!enabled) {
      return
    }
    return addRecoveryConsumer()
  }, [enabled])

  return {
    ...currentSnapshot,
    hasPairedDevice: currentSnapshot.devices.length > 0,
    refresh
  }
}

function resetPairedMobileDevices(): void {
  latestRequestId += 1
  activeRequest = null
  publish(EMPTY_SNAPSHOT)
  if (enabledConsumerCount > 0) {
    void refreshPairedMobileDevices({ force: true }).catch(() => {})
  }
}

onPairedServerChanged(resetPairedMobileDevices)
