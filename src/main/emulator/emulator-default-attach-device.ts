import type { EmulatorBridge } from './emulator-bridge'
import type { EmulatorDevice } from './backends/emulator-backend'
import { EmulatorError } from './emulator-errors'
import { emulatorFailureText } from '#shared/emulator/emulator-failure-copy'
import { normalizeSimulatorUdid } from './simctl-simulator-devices'

const isIphone = (device: EmulatorDevice): boolean =>
  device.backend === 'ios' && /iPhone/i.test(device.name)

/** iOS only: closing a pane powers off an Android emulator even if the user booted it. */
const isSameKindOfSimulator = (a: EmulatorDevice, b: EmulatorDevice): boolean =>
  a.backend === 'ios' && b.backend === 'ios' && a.detail === b.detail && isIphone(a) === isIphone(b)

export function findBootedWorkspaceDevice(
  devices: EmulatorDevice[],
  current?: string
): EmulatorDevice | undefined {
  if (!current) {
    return undefined
  }
  return devices.find(
    (device) =>
      device.id === (device.backend === 'ios' ? normalizeSimulatorUdid(current) : current) &&
      device.isAvailable &&
      device.state === 'booted'
  )
}

// The workspace's still-booted device, then the configured default, then a running device
// (for an iOS simulator in use, a free one with the same runtime).
export async function resolveDefaultAttachDevice(
  bridge: Pick<EmulatorBridge, 'listAllDevices'>,
  {
    current,
    configured,
    isOccupied
  }: {
    current?: string
    configured?: string
    isOccupied: (deviceId: string) => boolean
  }
): Promise<string> {
  if (!current && configured) {
    return configured
  }
  const all = await bridge.listAllDevices()
  const available = all.filter((device) => device.isAvailable)
  const booted = available.filter((device) => device.state === 'booted')
  const currentDevice = findBootedWorkspaceDevice(all, current)
  if (currentDevice) {
    return currentDevice.id
  }
  if (configured) {
    return configured
  }
  const running = booted.find(isIphone) ?? booted[0]
  const free =
    running && isOccupied(running.id)
      ? booted.find((device) => isSameKindOfSimulator(device, running) && !isOccupied(device.id))
      : undefined
  const device = free ?? running ?? available.find(isIphone) ?? available[0] ?? all[0]
  if (!device) {
    throw new EmulatorError('emulator_device_not_found', emulatorFailureText('noDeviceSpecified'))
  }
  return device.id
}
