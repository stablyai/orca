import { attachEmulatorOnRuntime } from '@/lib/simulator/runtime/emulator-runtime-attach'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { runningAvdName } from '../devices/emulator-device-state'
import type {
  EmulatorPaneAttachResult,
  EmulatorStreamInfo,
  SimulatorDeviceRow
} from '@/lib/simulator/runtime/emulator-pane-types'

/** Whether the live device keeps running when the host refuses `target`. A paired server's stream is
 *  closed by then, and without a target the host already found no live device to reuse. */
export function survivesRefusal(
  runtimeTarget: RuntimeClientTarget,
  target: string | undefined,
  live: EmulatorStreamInfo | undefined,
  liveTarget: string | null
): boolean {
  return (
    runtimeTarget.kind === 'local' &&
    Boolean(target && liveTarget) &&
    (live?.deviceUdid || live?.device) === liveTarget
  )
}

/** Attaches the pane's device; `onFailed` runs for each error, after which the host may have stopped the old device. */
export function attachPaneDevice(args: {
  worktreeId: string
  runtimeTarget: RuntimeClientTarget
  devices: SimulatorDeviceRow[]
  target: string | undefined
  supportsPreferences: boolean
  onRetarget: (device: string) => void
  onFailed: () => void
}): Promise<EmulatorPaneAttachResult> {
  return attachWithAvdFallback(args.devices, args.target, args.onRetarget, async (device) => {
    try {
      return await attachEmulatorOnRuntime<EmulatorPaneAttachResult>(
        args.worktreeId,
        {
          ...(device ? { device } : {}),
          ...(args.supportsPreferences ? { userInitiated: true } : {}),
          focus: false
        },
        args.runtimeTarget
      )
    } catch (error) {
      args.onFailed()
      throw error
    }
  })
}

// Once the host no longer finds an emulator's serial, attach by its AVD name.
async function attachWithAvdFallback(
  devices: SimulatorDeviceRow[],
  target: string | undefined,
  onRetarget: (device: string) => void,
  attachTo: (device: string | undefined) => Promise<EmulatorPaneAttachResult>
): Promise<EmulatorPaneAttachResult> {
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
