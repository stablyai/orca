import type { EmulatorBridge } from './emulator-bridge'
import { EmulatorError } from './emulator-errors'

export function deviceInUseError(deviceId: string, holderWorktreeId?: string): EmulatorError {
  const holder = holderWorktreeId ? ` (${holderWorktreeId})` : ''
  return new EmulatorError(
    'emulator_device_in_use',
    `${deviceId} is in use by another workspace${holder}. Attach a different device, or pass --share to use it together.`
  )
}

export function isDeviceInUseError(error: unknown): boolean {
  return error instanceof EmulatorError && error.code === 'emulator_device_in_use'
}

type OccupancyBridge = Pick<
  EmulatorBridge,
  'listActiveSessions' | 'listBackends' | 'resolveTargetUdid' | 'unregisterActiveEmulator'
>

/** Throws when another workspace's live session is on `device`. */
export async function assertDeviceNotInUse(
  bridge: OccupancyBridge,
  worktreeId: string,
  device: string
): Promise<void> {
  const others = (await bridge.listActiveSessions()).filter((row) => row.worktreeId !== worktreeId)
  if (others.length === 0) {
    return
  }
  // A held id needs no lookup, which could fail and let the attach drop the caller's session first.
  const deviceId = others.some((session) => session.deviceUdid === device)
    ? device
    : // A device that does not resolve yet, such as a shut down AVD, is in no session.
      await bridge.resolveTargetUdid({ device }).then(
        (target) => target.udid,
        () => null
      )
  const holders = others.filter((session) => session.deviceUdid === deviceId)
  const [holder] = holders
  if (!holder) {
    return
  }
  const backend = bridge.listBackends().find((item) => item.kind === holder.backend)
  const devices = (await backend?.listDevices().catch(() => null)) ?? []
  if (devices.find((item) => item.id === deviceId)?.state !== 'shutdown') {
    throw deviceInUseError(holder.deviceUdid, holder.worktreeId)
  }
  // iOS keeps the session of a simulator that was shut down outside Orca.
  for (const { worktreeId: staleWorktreeId } of holders) {
    bridge.unregisterActiveEmulator(staleWorktreeId)
  }
}
