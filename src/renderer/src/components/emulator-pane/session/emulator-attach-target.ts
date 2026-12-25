import type { EmulatorSelectionRequired } from '../../../../../shared/emulator/emulator-opening-preferences'
import { runningAvdName } from '../devices/emulator-device-state'
import type {
  EmulatorPaneSession,
  SimulatorDeviceRow
} from '@/lib/simulator/runtime/emulator-pane-types'

type EmulatorAttachResult = {
  attached?: boolean
  info?: EmulatorPaneSession['info']
  selectionRequired?: EmulatorSelectionRequired
}

// Once the host no longer finds an emulator's serial, attach by its AVD name.
export async function attachWithAvdFallback<Result extends EmulatorAttachResult>(
  devices: SimulatorDeviceRow[],
  target: string | undefined,
  onRetarget: (device: string) => void,
  attachTo: (device: string | undefined) => Promise<Result>
): Promise<Result> {
  const avdName = runningAvdName(devices, target)
  try {
    const result = await attachTo(target)
    if (!avdName || avdName === target || result.selectionRequired !== 'missing') {
      return result
    }
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (!avdName || avdName === target || code !== 'emulator_device_not_found') {
      throw error
    }
  }
  onRetarget(avdName)
  return attachTo(avdName)
}
