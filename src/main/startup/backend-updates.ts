import type { BrowserWindow } from 'electron'
import type { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { backendRoleMessages } from '../backend-desktop/backend-supervisor-state'
import type { DetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { createBackendDesktopCoreCalls } from '../ipc/runtime-client/backend-core-calls'
import type { BackendNativeUiWrites } from '../ipc/runtime-client/backend-native-ui-writes'
import type { BackendShutdownCheckpointClient } from '../ipc/runtime-client/backend-shutdown-checkpoint'
import { scheduleMainWindowAutoUpdaterSetup } from '../updater/lifecycle/main-window-updater'
import { applyAutomaticUpdatesSetting } from '../updater/updater-service-slot'
import { whenBackendTeamCapabilitiesReady } from './backend-team-capabilities'

function whenBackendUnavailable(backend: BackendSupervisor): Promise<void> {
  return new Promise((resolve) => {
    if (backend.getConnectionState().unavailable) {
      resolve()
      return
    }
    const unsubscribe = backend.onConnectionStateChanged(({ unavailable }) => {
      if (unavailable) {
        unsubscribe()
        resolve()
      }
    })
  })
}

/** Keep the updater in main and ask the owner of the profile to prepare each restart. */
export function scheduleBackendUpdates(
  window: BrowserWindow,
  options: {
    backend: BackendSupervisor
    nativeSettings: DetachedNativeSettingsProjection
    nativeUiWrites: BackendNativeUiWrites
    backendCheckpoints: BackendShutdownCheckpointClient
    snapshotReady: Promise<void>
  }
): void {
  const { backend, nativeSettings, nativeUiWrites, backendCheckpoints, snapshotReady } = options
  const core = createBackendDesktopCoreCalls(backend)
  let settingsReady = false
  const settingsApplied = snapshotReady.then(() => {
    settingsReady = true
    applyAutomaticUpdatesSetting()
  })
  scheduleMainWindowAutoUpdaterSetup(window, nativeSettings, {
    areUpdateSettingsReady: () => settingsReady,
    whenReady: Promise.all([
      Promise.race([settingsApplied, whenBackendUnavailable(backend)]),
      whenBackendTeamCapabilitiesReady()
    ]).then(() => {}),
    hasWorkingAgents: () =>
      core.getUpdateBlockers().then(
        (facts) => facts.workingAgents,
        () => true
      ),
    // A lost backend moves nothing; the install itself then reports the lost connection.
    isBackendMovingChat: () =>
      core.getUpdateBlockers().then(
        (facts) => facts.chatMove,
        () => false
      ),
    onBeforeUpdateQuitFailure: 'abort',
    createBackendCheck: () => {
      const { incarnation } = backend.getConnectionState()
      const assertConnected = (): void => {
        const current = backend.getConnectionState()
        if (!incarnation || !current.connected || current.incarnation !== incarnation) {
          throw new Error(backendRoleMessages('runtime').disconnected)
        }
      }
      return { read: core.getUpdateBlockers, assertConnected }
    },
    onBeforeUpdateQuit: async () => {
      // The result includes past failures, even for closed windows. This restart requires its own save.
      await backendCheckpoints.awaitPending()
      await nativeUiWrites.prepareRestart()
    }
  })
}
