import { isPairedMobileDevice, type DeviceEntry } from './device-entry'
import { usesLegacyE2EE } from './device-sighting'

export type PairedDevicesChange = {
  /** True when only paired mobile display names changed; skips browser-row and relay-roster rebuilds. */
  labelOnly: boolean
  removedRuntimeDeviceIds: readonly string[]
}

/** Tells the host when the listed phones and runtime grants differ from what it was last told. */
export class PairedDeviceNotices {
  private listener: ((change: PairedDevicesChange) => void) | null = null
  private structuralKey = ''
  private labelsKey = ''
  private runtimeIds = new Set<string>()

  setListener(listener: ((change: PairedDevicesChange) => void) | null): void {
    this.listener = listener
  }

  /** The devices this launch started with: no change to tell anyone about. */
  startFrom(devices: readonly DeviceEntry[]): void {
    this.structuralKey = pairedDevicesStructuralKeyOf(devices)
    this.labelsKey = pairedDevicesLabelsKeyOf(devices)
    this.runtimeIds = runtimeIdsOf(devices)
  }

  publish(devices: readonly DeviceEntry[]): void {
    const structuralKey = pairedDevicesStructuralKeyOf(devices)
    const labelsKey = pairedDevicesLabelsKeyOf(devices)
    const structuralChanged = structuralKey !== this.structuralKey
    const labelsChanged = labelsKey !== this.labelsKey
    if (!structuralChanged && !labelsChanged) {
      return
    }
    const nextIds = runtimeIdsOf(devices)
    const removedRuntimeDeviceIds = [...this.runtimeIds].filter((id) => !nextIds.has(id))
    this.runtimeIds = nextIds
    this.structuralKey = structuralKey
    this.labelsKey = labelsKey
    try {
      this.listener?.({ labelOnly: !structuralChanged, removedRuntimeDeviceIds })
    } catch (error) {
      // The change already landed; a failing listener must not stop callers from taking it.
      console.error('[runtime] Paired device change listener failed:', error)
    }
  }
}

function runtimeIdsOf(devices: readonly DeviceEntry[]): Set<string> {
  return new Set(
    devices.filter((device) => device.scope === 'runtime').map((device) => device.deviceId)
  )
}

// Leaves out lastSeenAt and mobile labels: structural changes govern browser rows and relay rosters.
function pairedDevicesStructuralKeyOf(devices: readonly DeviceEntry[]): string {
  return JSON.stringify(
    devices
      .filter((device) => device.scope === 'runtime' || isPairedMobileDevice(device))
      .map((device) =>
        device.scope === 'runtime'
          ? device.deviceId
          : [device.deviceId, usesLegacyE2EE(device), device.bearerRetired === true]
      )
  )
}

function pairedDevicesLabelsKeyOf(devices: readonly DeviceEntry[]): string {
  return JSON.stringify(
    devices
      .filter((device) => isPairedMobileDevice(device))
      .map((device) => [device.deviceId, device.name])
  )
}
