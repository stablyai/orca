import { emulatorDevicePreference } from '../../emulator/emulator-opening-preference'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import { EmulatorError } from '../../emulator/emulator-errors'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import {
  disabledEmulatorAvailability,
  inspectEmulatorAvailability,
  type EmulatorAvailability
} from '../../emulator/emulator-availability'
import type { SimulatorDevice } from '../../emulator/simctl-simulator-devices'
import type { EmulatorDevice } from '../../emulator/backends/emulator-backend'
import type { RuntimeEmulatorCommandHost } from './runtime-emulator-commands'

type InventoryHost = Pick<RuntimeEmulatorCommandHost, 'getSettings'>
type EmulatorEnabledSetting = Pick<
  ReturnType<InventoryHost['getSettings']>,
  'mobileEmulatorEnabled'
>

// Unset means enabled. Inventory runs adb (which can start the adb server) and simctl, so a disabled emulator never probes.
export function assertEmulatorEnabled(settings: EmulatorEnabledSetting): void {
  if (settings.mobileEmulatorEnabled === false) {
    throw new EmulatorError('emulator_disabled', emulatorFailureText('disabled'))
  }
}

export async function inspectHostEmulatorAvailability(
  host: InventoryHost,
  requireBridge: () => EmulatorBridge
): Promise<EmulatorAvailability> {
  return host.getSettings().mobileEmulatorEnabled === false
    ? disabledEmulatorAvailability()
    : inspectEmulatorAvailability(requireBridge())
}

export async function listHostSimulators(
  host: InventoryHost,
  requireBridge: () => EmulatorBridge
): Promise<SimulatorDevice[]> {
  assertEmulatorEnabled(host.getSettings())
  return requireBridge().listSimulators()
}

export async function listHostEmulatorDevices(
  host: InventoryHost,
  requireBridge: () => EmulatorBridge
): Promise<EmulatorDevice[]> {
  const settings = host.getSettings()
  assertEmulatorEnabled(settings)
  const recent = settings.mobileEmulatorRecentDevices ?? []
  const devices = await requireBridge().listAllDevices()
  return devices.map((device) => {
    const identity = emulatorDevicePreference(device)
    const remembered = recent.find(
      (item) =>
        item.backend === identity?.backend && item.kind === identity.kind && item.id === identity.id
    )
    return remembered && (!device.lastUsedAt || remembered.lastUsedAt > device.lastUsedAt)
      ? { ...device, lastUsedAt: remembered.lastUsedAt }
      : device
  })
}
