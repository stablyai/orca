import type { z } from 'zod'
import type { EmulatorRepairInputParams } from '../../../shared/rpc-contract/emulator/emulator-params'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import type { EmulatorBridge, EmulatorEndedSession } from '../../emulator/emulator-bridge'
import { EmulatorError } from '../../emulator/emulator-errors'
import type { EmulatorSessionInfo } from '../../emulator/emulator-types'
import { restartSimulatorInputServices } from '../../emulator/simulator-device-hub-input'

export type SimulatorRepairParams = z.infer<typeof EmulatorRepairInputParams>

type SimulatorBridge = Pick<EmulatorBridge, 'endSession' | 'getActiveForWorktree'>

/** The workspace's session; throws unless it is still on the simulator the user confirmed. */
function requireActiveSimulator(
  bridge: SimulatorBridge,
  worktreeId: string | undefined,
  device: string
): EmulatorSessionInfo {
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
  return active
}

/** Restarts one simulator's input services on the user's confirmation, never on its own. */
export class SimulatorInputRepair {
  private readonly pending = new Map<string, Promise<EmulatorEndedSession>>()

  constructor(private readonly onSessionEnded: (ended: EmulatorEndedSession) => void) {}

  /** `reconnect` is false when the workspace left that simulator, or got a new helper, meanwhile. */
  async repair(
    bridge: SimulatorBridge,
    worktreeId: string | undefined,
    { device }: SimulatorRepairParams
  ): Promise<{ reconnect: boolean }> {
    const session = requireActiveSimulator(bridge, worktreeId, device)
    // Two panes, or two clicks, share one restart: a second would close the reopened apps again.
    let repair = this.pending.get(device)
    if (!repair) {
      repair = this.repairNow(bridge, session).finally(() => this.pending.delete(device))
      this.pending.set(device, repair)
    }
    const { worktreeIds } = await repair
    return { reconnect: worktreeIds.some((id) => id === worktreeId) }
  }

  private async repairNow(
    bridge: SimulatorBridge,
    session: EmulatorSessionInfo
  ): Promise<EmulatorEndedSession> {
    let ended: EmulatorEndedSession
    try {
      await restartSimulatorInputServices(session.deviceUdid)
    } finally {
      // The helper's connections die with the old services, which can restart even when the command
      // reports an error; the caller attaches again for a new one.
      ended = await bridge.endSession(session)
      this.onSessionEnded(ended)
    }
    return ended
  }
}
