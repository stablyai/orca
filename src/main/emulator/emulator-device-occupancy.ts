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

/** Returns the device to attach, as an id once resolved; throws when another workspace's live
 *  session is on it. The listing drops sessions whose device stopped outside Orca. */
export async function requireFreeDevice(
  bridge: Pick<EmulatorBridge, 'listActiveSessions' | 'resolveTargetUdid'>,
  worktreeId: string | undefined,
  device: string
): Promise<string> {
  const others = (await bridge.listActiveSessions()).filter((row) => row.worktreeId !== worktreeId)
  if (others.length === 0) {
    return device
  }
  // A held id needs no lookup, which could fail and let the attach drop the caller's session first.
  const deviceId = others.some((session) => session.deviceUdid === device)
    ? device
    : // A device that does not resolve yet, such as a shut down AVD, is in no session.
      await bridge.resolveTargetUdid({ device }).then(
        (target) => target.udid,
        () => null
      )
  const holder = others.find((session) => session.deviceUdid === deviceId)
  if (holder) {
    throw deviceInUseError(holder.deviceUdid, holder.worktreeId)
  }
  return deviceId ?? device
}

/** Devices whose attach is still starting: no session names them yet, but they are taken. */
export class EmulatorAttachClaims {
  private readonly starting = new Map<symbol, { device: string; worktreeId?: string }>()

  /** Returns the release. An exclusive claim refuses a device another workspace is starting. */
  claim(device: string, worktreeId: string | undefined, exclusive: boolean): () => void {
    if (exclusive) {
      for (const other of this.starting.values()) {
        if (other.device === device && other.worktreeId !== worktreeId) {
          throw deviceInUseError(device, other.worktreeId)
        }
      }
    }
    const key = Symbol()
    this.starting.set(key, { device, worktreeId })
    return () => void this.starting.delete(key)
  }
}
