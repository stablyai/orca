import { app, type BrowserWindow } from 'electron'
import type { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { backendRoleMessages } from '../backend-desktop/backend-supervisor-state'
import type { DetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { createBackendDesktopCoreCalls } from '../ipc/runtime-client/backend-core-calls'
import type { BackendNativeUiWrites } from '../ipc/runtime-client/backend-native-ui-writes'
import type { BackendShutdownCheckpointClient } from '../ipc/runtime-client/backend-shutdown-checkpoint'
import { scheduleMainWindowAutoUpdaterSetup } from '../updater/lifecycle/main-window-updater'
import { whenBackendTeamCapabilitiesReady } from './backend-team-capabilities'

function whenSettingsReadyOrBackendStopped(
  snapshotReady: Promise<void>,
  backend: BackendSupervisor
): Promise<void> {
  if (backend.hasGivenUp() || backend.getConnectionState().unavailable) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    let settled = false
    let unsubscribeBackend: (() => void) | undefined
    const settle = (): void => {
      if (settled) {
        return
      }
      settled = true
      unsubscribeBackend?.()
      app.removeListener('will-quit', settle)
      resolve()
    }
    unsubscribeBackend = backend.onConnectionStateChanged((next) => {
      if (next.unavailable || backend.hasGivenUp()) {
        settle()
      }
    })
    app.once('will-quit', settle)
    if (backend.hasGivenUp() || backend.getConnectionState().unavailable) {
      settle()
      return
    }
    void snapshotReady.then(settle, settle)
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
  scheduleMainWindowAutoUpdaterSetup(window, nativeSettings, {
    whenReady: Promise.all([
      whenSettingsReadyOrBackendStopped(snapshotReady, backend),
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
