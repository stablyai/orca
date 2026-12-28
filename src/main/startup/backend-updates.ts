import type { BrowserWindow } from 'electron'
import type { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { backendRoleMessages } from '../backend-desktop/backend-supervisor-state'
import type { DetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { createBackendDesktopCoreCalls } from '../ipc/runtime-client/backend-core-calls'
import type { BackendNativeUiWrites } from '../ipc/runtime-client/backend-native-ui-writes'
import type { BackendShutdownCheckpointClient } from '../ipc/runtime-client/backend-shutdown-checkpoint'
import { scheduleMainWindowAutoUpdaterSetup } from '../updater/lifecycle/main-window-updater'
import { whenBackendTeamCapabilitiesReady } from './backend-team-capabilities'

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
    whenReady: Promise.all([snapshotReady, whenBackendTeamCapabilitiesReady()]).then(() => {}),
    hasWorkingAgents: () =>
      core.getUpdateBlockers().then(
        (facts) => facts.workingAgents,
        () => true
      ),
    onBeforeUpdateQuitFailure: 'abort',
    onBeforeUpdateQuit: async () => {
      const { incarnation } = backend.getConnectionState()
      const assertConnected = (): void => {
        const current = backend.getConnectionState()
        if (!incarnation || !current.connected || current.incarnation !== incarnation) {
          throw new Error(backendRoleMessages('runtime').disconnected)
        }
      }
      assertConnected()
      if (!(await backendCheckpoints.awaitPending()).ok) {
        throw new Error('Backend did not confirm the saved window state.')
      }
      await nativeUiWrites.prepareRestart()
      const { runningWork, wslMove } = await core.getUpdateBlockers()
      return { runningWork, wslMove, assertConnected }
    }
  })
}
