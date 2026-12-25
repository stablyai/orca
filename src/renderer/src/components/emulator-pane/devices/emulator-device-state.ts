import type { SimulatorDeviceRow } from '@/lib/simulator/runtime/emulator-pane-types'

// An emulator's adb serial dies with it; its AVD name boots it again.
export function runningAvdName(
  devices: SimulatorDeviceRow[],
  serial: string | null | undefined
): string | undefined {
  return devices.find((device) => device.udid === serial && device.runtime === 'emulator')?.name
}

/** Moves a stopped AVD's row to the serial it boots on, or a running one's back to its AVD name.
 *  A row already listed under the new udid is stale: a dying emulator keeps its serial for seconds. */
function rekeyAvdRow(
  devices: SimulatorDeviceRow[],
  runtime: 'avd' | 'emulator',
  udid: string | null | undefined,
  nextUdid: string | null | undefined
): SimulatorDeviceRow[] {
  const row = devices.find((device) => device.udid === udid && device.runtime === runtime)
  if (!row || !nextUdid || nextUdid === udid) {
    return devices
  }
  const rekeyed = { ...row, udid: nextUdid, runtime: runtime === 'avd' ? 'emulator' : 'avd' }
  return devices
    .filter((device) => device.udid !== nextUdid)
    .map((device) => (device === row ? rekeyed : device))
}

export function markSimulatorDeviceState(
  devices: SimulatorDeviceRow[],
  target: string | null | undefined,
  state: string
): SimulatorDeviceRow[] {
  if (!target) {
    return devices
  }

  let changed = false
  const next = devices.map((device) => {
    if (device.udid !== target && device.name !== target) {
      return device
    }
    if (device.state === state) {
      return device
    }
    changed = true
    return { ...device, state }
  })

  return changed ? next : devices
}

export function markSimulatorDeviceBooted(
  devices: SimulatorDeviceRow[],
  target: string | null | undefined,
  avdName?: string
): SimulatorDeviceRow[] {
  return markSimulatorDeviceState(rekeyAvdRow(devices, 'avd', avdName, target), target, 'Booted')
}

export function markSimulatorDeviceShutdown(
  devices: SimulatorDeviceRow[],
  target: string | null | undefined,
  avdName?: string
): SimulatorDeviceRow[] {
  // Mark by serial before the rekey: running emulators can share an AVD name.
  const rows = markSimulatorDeviceState(devices, target, 'Shutdown')
  return rekeyAvdRow(rows, 'emulator', target, avdName)
}
