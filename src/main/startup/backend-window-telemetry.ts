import type { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD } from '#shared/backend/backend-control-lane'
import {
  BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
  BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL
} from '#shared/backend/backend-telemetry-ipc-channels'
import { setBackendMainWindowLoadedListener } from './main-window/main-window-controller'
import { createBackendProfileTelemetryOwnerSync } from './profile-startup/desktop-profile-instance-lock'

export function installBackendWindowTelemetry(backend: BackendSupervisor) {
  // Deliver window-loaded once per connected incarnation (including during pending quit before teardown) and retry if the notify rejects.
  let mainWindowLoaded = false
  let mainWindowLoadedDisposed = false
  let currentBackendIncarnation: string | null = null
  let notifiedLoadedIncarnation: string | null = null
  let notifyingLoadedIncarnation: string | null = null
  const profileOwnerSync = createBackendProfileTelemetryOwnerSync((owned) => {
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel: BACKEND_TELEMETRY_PROFILE_OWNER_NOTIFY_CHANNEL,
        senderId: 0,
        args: [owned]
      })
      .catch(() => {})
  })
  const deliverMainWindowLoadedIfReady = (): void => {
    const incarnation = currentBackendIncarnation
    if (
      mainWindowLoadedDisposed ||
      !mainWindowLoaded ||
      !incarnation ||
      notifiedLoadedIncarnation === incarnation ||
      notifyingLoadedIncarnation === incarnation
    ) {
      return
    }
    notifyingLoadedIncarnation = incarnation
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel: BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
        senderId: 0,
        args: []
      })
      .then(
        () => {
          if (notifyingLoadedIncarnation === incarnation) {
            notifyingLoadedIncarnation = null
          }
          if (!mainWindowLoadedDisposed && currentBackendIncarnation === incarnation) {
            notifiedLoadedIncarnation = incarnation
          }
        },
        () => {
          if (notifyingLoadedIncarnation === incarnation) {
            notifyingLoadedIncarnation = null
          }
        }
      )
  }
  setBackendMainWindowLoadedListener(() => {
    mainWindowLoaded = true
    deliverMainWindowLoadedIfReady()
  })
  return {
    onConnectionChanged(connected: boolean, incarnation?: string | null) {
      currentBackendIncarnation = connected ? (incarnation ?? 'connected') : null
      profileOwnerSync.onConnectionChanged(connected, incarnation)
      deliverMainWindowLoadedIfReady()
    },
    dispose() {
      profileOwnerSync.dispose()
      mainWindowLoadedDisposed = true
      currentBackendIncarnation = null
      setBackendMainWindowLoadedListener(null)
    }
  }
}
