import type { z } from 'zod'
import type { EmulatorKeyboardParams } from '../../../shared/rpc-contract/emulator/emulator-params'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import { EmulatorError } from '../../emulator/emulator-errors'
import type { EmulatorSessionInfo } from '../../emulator/emulator-types'
import {
  readSimulatorHardwareKeyboard,
  setSimulatorHardwareKeyboard,
  toggleSimulatorSoftwareKeyboard
} from '../../emulator/serve-sim-keyboard-controls'
import { assertSimulatorInputNotShadowedByDeviceHub } from '../../emulator/simulator-device-hub-input'

export type SimulatorKeyboardParams = z.infer<typeof EmulatorKeyboardParams>

type SimulatorBridge = Pick<EmulatorBridge, 'getActiveForWorktree'>

/** The workspace's simulator, only while it is still the one the caller acted on. */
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

export async function runSimulatorKeyboardAction(
  bridge: SimulatorBridge,
  worktreeId: string | undefined,
  { action, device }: SimulatorKeyboardParams
): Promise<{ hardwareKeyboard: boolean | null }> {
  const { deviceUdid, wsUrl } = requireActiveSimulator(bridge, worktreeId, device)
  if (action === 'toggle-software') {
    await assertSimulatorInputNotShadowedByDeviceHub(deviceUdid)
    await toggleSimulatorSoftwareKeyboard(wsUrl)
    return { hardwareKeyboard: null }
  }
  if (action === 'status') {
    return { hardwareKeyboard: await readSimulatorHardwareKeyboard(wsUrl, deviceUdid) }
  }
  const enabled = action === 'connect-hardware'
  await setSimulatorHardwareKeyboard(wsUrl, deviceUdid, enabled)
  return { hardwareKeyboard: enabled }
}
