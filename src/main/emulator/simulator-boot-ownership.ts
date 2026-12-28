import type { EmulatorShutdownOptions } from './backends/emulator-backend'
import {
  ensureSimulatorBooted,
  normalizeSimulatorUdid,
  shutdownSimulatorDevice
} from './simctl-simulator-devices'

/** The one record of which simulators Orca booted, kept per device rather than per session: a
 *  re-attach or an overlapping attach finds the simulator already Booted, yet Orca still owns it. */
export class SimulatorBootOwnership {
  private readonly bootedByOrca = new Set<string>()

  async boot(udid: string): Promise<void> {
    const normalizedUdid = normalizeSimulatorUdid(udid)
    if (await ensureSimulatorBooted(normalizedUdid)) {
      this.bootedByOrca.add(normalizedUdid)
    }
  }

  /** Recycles a wedged boot without changing who owns the simulator. */
  async reboot(udid: string): Promise<void> {
    const normalizedUdid = normalizeSimulatorUdid(udid)
    await shutdownSimulatorDevice(normalizedUdid)
    await ensureSimulatorBooted(normalizedUdid)
  }

  async shutdown(udid: string, options: EmulatorShutdownOptions = {}): Promise<void> {
    const normalizedUdid = normalizeSimulatorUdid(udid)
    if (options.onlyIfBootedByOrca && !this.bootedByOrca.has(normalizedUdid)) {
      return
    }
    await shutdownSimulatorDevice(normalizedUdid)
    this.bootedByOrca.delete(normalizedUdid)
  }
}
