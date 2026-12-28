import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { BackendConnectionState } from '#shared/backend/backend-service-constants'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { MainThreadHangWatchdogHandle } from '../hang-watchdog/main-thread-hang-watchdog'
import { createBackendDesktopCoreCalls } from '../ipc/runtime-client/backend-core-calls'
import type { BackendRuntimeControlClient } from '../ipc/runtime-client/backend-runtime-forwarding'
import {
  invalidatePendingQuitAndStopAllSessions,
  setBackendTrayAndQuitBridge,
  syncMacMenuBarIcon
} from './main-window/main-window-actions'

export type BackendTrayAndQuitSupervisor = BackendRuntimeControlClient & {
  getConnectionState(): BackendConnectionState
}

export type BackendTrayAndQuitHandle = {
  onSettingsSnapshot(settings: Readonly<GlobalSettings>): void
  onFirstSettingsSnapshot(listener: (settings: Readonly<GlobalSettings>) => void): () => void
  onBackendConnectionChanged(connected: boolean, incarnation?: string | null): void
  dispose(): void
}

/**
 * Joins backend-mode tray creation, macOS menu-bar sync, and fail-closed "Quit Completely"
 * checks to the live backend settings snapshot and incarnation.
 */
export function installBackendTrayAndQuit(options: {
  backend: BackendTrayAndQuitSupervisor
  nativeSettings: NativeSettingsProjection
  hangWatchdog: MainThreadHangWatchdogHandle | null
}): BackendTrayAndQuitHandle {
  const { backend, nativeSettings, hangWatchdog } = options
  const coreCalls = createBackendDesktopCoreCalls(backend)
  const firstSnapshotListeners = new Set<(settings: Readonly<GlobalSettings>) => void>()
  let settingsSnapshotReceived = false
  let pendingTrayCreate: (() => void) | null = null
  const initialConnection = backend.getConnectionState()
  let lastConnectedIncarnation: string | null =
    initialConnection.connected && initialConnection.incarnation
      ? initialConnection.incarnation
      : null
  let disposed = false

  const unsubscribeSettings = nativeSettings.onSettingsChanged((updates, settings) => {
    if ('showMenuBarIcon' in updates) {
      hangWatchdog?.setMenuBarIconSetting(settings.showMenuBarIcon !== false)
      syncMacMenuBarIcon(settings.showMenuBarIcon !== false)
    }
  })

  setBackendTrayAndQuitBridge({
    whenTraySettingsReady(create) {
      if (disposed) {
        return
      }
      if (settingsSnapshotReceived) {
        create()
        return
      }
      pendingTrayCreate = create
    },
    async canStopAllSessions() {
      if (disposed) {
        return { allowed: false, incarnation: null }
      }
      const before = backend.getConnectionState()
      if (!before.connected || !before.incarnation) {
        return { allowed: false, incarnation: null }
      }
      try {
        const allowed = await coreCalls.canStopAllSessions()
        const after = backend.getConnectionState()
        if (disposed || !allowed || !after.connected || after.incarnation !== before.incarnation) {
          return { allowed: false, incarnation: null }
        }
        return { allowed: true, incarnation: before.incarnation }
      } catch {
        return { allowed: false, incarnation: null }
      }
    },
    async confirmNoDaemonSessionsRemain(expectedIncarnation) {
      if (disposed) {
        return false
      }
      const before = backend.getConnectionState()
      if (
        !before.connected ||
        !before.incarnation ||
        (expectedIncarnation !== null && before.incarnation !== expectedIncarnation)
      ) {
        return false
      }
      try {
        const confirmed = await coreCalls.confirmNoDaemonSessionsRemain()
        const after = backend.getConnectionState()
        return !disposed && confirmed && after.connected && after.incarnation === before.incarnation
      } catch {
        return false
      }
    }
  })

  return {
    onSettingsSnapshot(settings) {
      if (disposed || settingsSnapshotReceived) {
        return
      }
      settingsSnapshotReceived = true
      hangWatchdog?.setMenuBarIconSetting(settings.showMenuBarIcon !== false)
      for (const listener of Array.from(firstSnapshotListeners)) {
        listener(settings)
      }
      firstSnapshotListeners.clear()
      const create = pendingTrayCreate
      pendingTrayCreate = null
      create?.()
    },

    onFirstSettingsSnapshot(listener) {
      if (disposed) {
        return () => {}
      }
      if (settingsSnapshotReceived) {
        listener(nativeSettings.getSettings())
        return () => {}
      }
      firstSnapshotListeners.add(listener)
      return () => {
        firstSnapshotListeners.delete(listener)
      }
    },

    onBackendConnectionChanged(connected, incarnation) {
      const nextIncarnation = connected && incarnation ? incarnation : null
      if (!nextIncarnation || nextIncarnation !== lastConnectedIncarnation) {
        lastConnectedIncarnation = nextIncarnation
        invalidatePendingQuitAndStopAllSessions()
      }
    },

    dispose() {
      if (disposed) {
        return
      }
      disposed = true
      pendingTrayCreate = null
      firstSnapshotListeners.clear()
      unsubscribeSettings()
      invalidatePendingQuitAndStopAllSessions()
      setBackendTrayAndQuitBridge(null)
    }
  }
}
