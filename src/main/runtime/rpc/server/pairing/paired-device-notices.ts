import { isPairedMobileDevice, type DeviceEntry } from './device-entry'
import { usesLegacyE2EE } from './device-sighting'

export type PairedDevicesChange = {
  /** Only names or a link's first use changed; skips browser-row and relay-roster rebuilds. */
  labelOnly: boolean
}

/** Tells the host when the listed phones and runtime grants differ from what it was last told. */
export class PairedDeviceNotices {
  private listener: ((change: PairedDevicesChange) => void) | null = null
  private structuralKey = ''
  private labelsKey = ''

  setListener(listener: ((change: PairedDevicesChange) => void) | null): void {
    this.listener = listener
  }

  /** The devices this launch started with: no change to tell anyone about. */
  startFrom(devices: readonly DeviceEntry[]): void {
    this.structuralKey = pairedDevicesStructuralKeyOf(devices)
    this.labelsKey = pairedDevicesLabelsKeyOf(devices)
  }

  publish(devices: readonly DeviceEntry[]): void {
    const structuralKey = pairedDevicesStructuralKeyOf(devices)
    const labelsKey = pairedDevicesLabelsKeyOf(devices)
    const structuralChanged = structuralKey !== this.structuralKey
    const labelsChanged = labelsKey !== this.labelsKey
    if (!structuralChanged && !labelsChanged) {
      return
    }
    this.structuralKey = structuralKey
    this.labelsKey = labelsKey
    try {
      this.listener?.({ labelOnly: !structuralChanged })
    } catch (error) {
      // The change already landed; a failing listener must not stop callers from taking it.
      console.error('[runtime] Paired device change listener failed:', error)
    }
  }
}

// Leaves out lastSeenAt and mobile labels: structural changes govern browser rows and relay rosters.
function pairedDevicesStructuralKeyOf(devices: readonly DeviceEntry[]): string {
  return JSON.stringify(
    devices
      .filter((device) => device.scope === 'runtime' || isPairedMobileDevice(device))
      .map((device) =>
        device.scope === 'runtime'
          ? [
              device.deviceId,
              device.ticket === true,
              ...(device.grants ? [...device.grants].sort() : [])
            ]
          : [device.deviceId, usesLegacyE2EE(device), device.bearerRetired === true]
      )
  )
}

function pairedDevicesLabelsKeyOf(devices: readonly DeviceEntry[]): string {
  return JSON.stringify(
    devices
      .filter((device) => device.lastSeenAt > 0)
      .map((device) => [device.deviceId, device.name])
  )
}
