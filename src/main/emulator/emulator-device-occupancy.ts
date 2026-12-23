import type { EmulatorBridge } from './emulator-bridge'
import { EmulatorError } from './emulator-errors'

export function deviceInUseError(deviceId: string, holderWorktreeId?: string): EmulatorError {
  const holder = holderWorktreeId ? ` (${holderWorktreeId})` : ''
  return new EmulatorError(
    'emulator_device_in_use',
    `${deviceId} is in use by another workspace${holder}. Attach a different device, or pass --share to use it together.`
  )
}

/** Throws when another workspace's live session is on `device`. */
export async function assertDeviceNotInUse(
  bridge: Pick<EmulatorBridge, 'listActiveSessions' | 'listBackends'>,
  worktreeId: string,
  device: string
): Promise<void> {
  for (const session of await bridge.listActiveSessions()) {
    if (session.worktreeId === worktreeId) {
      continue
    }
    const backend = bridge.listBackends().find((item) => item.kind === session.backend)
    // A device that does not resolve yet, such as a shut down AVD, is in no session.
    const deviceId = await backend?.resolveDeviceId(device).catch(() => null)
    if (deviceId === session.deviceUdid) {
      throw deviceInUseError(session.deviceUdid, session.worktreeId)
    }
  }
}
