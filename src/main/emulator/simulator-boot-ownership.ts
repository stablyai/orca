import type { EmulatorShutdownOptions } from './backends/emulator-backend'
import {
  ensureSimulatorBooted,
  listSimulatorDevices,
  shutdownSimulatorDevice
} from './simctl-simulator-devices'

async function readBootToken(udid: string): Promise<string | null> {
  try {
    const device = (await listSimulatorDevices()).find((candidate) => candidate.udid === udid)
    return device?.state === 'Booted' ? (device.lastBootedAt ?? null) : null
  } catch {
    return null
  }
}

/** Tracks the boot instance Orca started per device so re-attach keeps ownership when unchanged
 *  and drops it if the simulator was shut down and rebooted externally. */
export class SimulatorBootOwnership {
  private readonly bootedByOrca = new Map<string, string | null>()

  async boot(udid: string): Promise<void> {
    if (await ensureSimulatorBooted(udid)) {
      this.bootedByOrca.set(udid, await readBootToken(udid))
      return
    }
    const recorded = this.bootedByOrca.get(udid)
    if (recorded === undefined || recorded === null) {
      return
    }
    const current = await readBootToken(udid)
    if (current !== null && current !== recorded) {
      this.bootedByOrca.delete(udid)
    }
  }

  /** Recycles a wedged boot and refreshes the boot token when Orca owns the simulator. */
  async reboot(udid: string): Promise<void> {
    await shutdownSimulatorDevice(udid)
    await ensureSimulatorBooted(udid)
    if (this.bootedByOrca.has(udid)) {
      this.bootedByOrca.set(udid, await readBootToken(udid))
    }
  }

  async shutdown(udid: string, options: EmulatorShutdownOptions = {}): Promise<void> {
    if (options.onlyIfBootedByOrca) {
      const recorded = this.bootedByOrca.get(udid)
      if (recorded === undefined) {
        return
      }
      if (recorded !== null) {
        const current = await readBootToken(udid)
        if (current !== null && current !== recorded) {
          this.bootedByOrca.delete(udid)
          return
        }
      }
    }
    await shutdownSimulatorDevice(udid)
    this.bootedByOrca.delete(udid)
  }
}
