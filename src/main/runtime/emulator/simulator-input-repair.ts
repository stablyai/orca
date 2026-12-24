import type { z } from 'zod'
import type { EmulatorRepairInputParams } from '../../../shared/rpc-contract/emulator/emulator-params'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import type { EmulatorBridge, EmulatorEndedSession } from '../../emulator/emulator-bridge'
import { EmulatorError } from '../../emulator/emulator-errors'
import {
  isDeviceHubInputActive,
  restartSimulatorInputServices
} from '../../emulator/simulator-device-hub-input'

export type SimulatorRepairParams = z.infer<typeof EmulatorRepairInputParams>

type SimulatorBridge = Pick<EmulatorBridge, 'exec' | 'getActiveForWorktree' | 'kill'>

/** Throws unless the workspace is still on the simulator the user confirmed. */
function requireActiveSimulator(
  bridge: SimulatorBridge,
  worktreeId: string | undefined,
  device: string
): void {
  const active = bridge.getActiveForWorktree(worktreeId)
  if (!active) {
    throw new EmulatorError('emulator_no_active', emulatorFailureText('noSession'))
  }
  if (active.backend !== 'ios') {
    throw new EmulatorError('emulator_unsupported', 'Only iOS simulators support this.')
  }
  if (active.deviceUdid !== device) {
    throw new EmulatorError('emulator_no_active', emulatorFailureText('simulatorChanged'))
  }
}

/** Restarts one simulator's input services on the user's confirmation, never on its own. */
export class SimulatorInputRepair {
  private readonly pending = new Map<string, Promise<{ repaired: boolean }>>()

  constructor(private readonly onSessionEnded: (ended: EmulatorEndedSession) => void) {}

  async repair(
    bridge: SimulatorBridge,
    worktreeId: string | undefined,
    { device, force }: SimulatorRepairParams
  ): Promise<{ repaired: boolean }> {
    requireActiveSimulator(bridge, worktreeId, device)
    // Two panes, or two clicks, share one restart: a second would close the reopened apps again.
    const pending = this.pending.get(device)
    if (pending) {
      return pending
    }
    const repair = this.repairNow(bridge, worktreeId, device, force === true).finally(() =>
      this.pending.delete(device)
    )
    this.pending.set(device, repair)
    return repair
  }

  private async repairNow(
    bridge: SimulatorBridge,
    worktreeId: string | undefined,
    device: string,
    force: boolean
  ): Promise<{ repaired: boolean }> {
    const blocked = await isDeviceHubInputActive(device)
    if (!blocked && !force) {
      return { repaired: false }
    }
    // The flag read takes a moment, long enough to switch simulators.
    requireActiveSimulator(bridge, worktreeId, device)
    try {
      await (blocked
        ? bridge.exec('repair-input', { device })
        : restartSimulatorInputServices(device))
    } finally {
      // The helper's connections died with the old services, which can restart even when the command
      // reports an error; the caller attaches again for a new one.
      this.onSessionEnded(await bridge.kill(device))
    }
    return { repaired: true }
  }
}
