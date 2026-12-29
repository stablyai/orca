import type { EmulatorBackend } from './backends/emulator-backend'
import type { EmulatorSessionState } from './emulator-bridge-types'

/** Stops every helper and each device Orca booted. */
export async function tearDownEmulators(
  backends: readonly EmulatorBackend[],
  sessions: readonly EmulatorSessionState[]
): Promise<void> {
  // Per backend, so a slow Simulator shutdown cannot use up the time Android has at quit.
  await Promise.allSettled(
    backends.map(async (backend) => {
      await Promise.allSettled(
        sessions
          .filter((session) => session.backend === backend.kind)
          .map((session) => endSession(backend, session))
      )
      await backend.shutdownDevicesBootedByOrca?.()
    })
  )
}

async function endSession(backend: EmulatorBackend, session: EmulatorSessionState): Promise<void> {
  if (!session.managed) {
    await backend.restoreHardwareKeyboardLayout?.(session.deviceUdid)
    return
  }
  await backend.stopHelperForDevice(session.deviceUdid, { helperPid: session.pid }).catch(() => {})
  // The backend's own sweep covers streamed and detached devices alike.
  if (!backend.shutdownDevicesBootedByOrca) {
    await backend.shutdownDevice(session.deviceUdid, { onlyIfBootedByOrca: true })
  }
}
