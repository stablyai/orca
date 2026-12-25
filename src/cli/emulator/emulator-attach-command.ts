import { EMULATOR_ATTACH_RPC_TIMEOUT_MS } from '../../shared/emulator/emulator-attach-timeouts'
import type { HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { getEmulatorCommandTarget } from './emulator-command-target'
import { readAndroidGpuFlag } from './emulator-gpu-flag'
import { getAttachSplitParam } from './emulator-tabs'

type EmulatorAttachResult = {
  info?: {
    deviceUdid?: string
    streamUrl?: string
  }
  deviceUdid?: string
  streamUrl?: string
}

export async function attachEmulator({ flags, client, cwd, json }: HandlerContext): Promise<void> {
  const { device, worktree } = await getEmulatorCommandTarget(flags, cwd, client)
  const shared = device && /^shared-(android|ios):/.test(device)
  const gpuFlag = await readAndroidGpuFlag(flags, device, client)
  const focus = flags.get('focus') === true
  // Cold boots and wedged-simulator recovery can exceed the normal RPC timeout.
  const res = await client.call(
    shared ? 'emulator.openSharedAndroid' : 'emulator.attach',
    shared
      ? { device }
      : {
          device,
          worktree,
          focus,
          gpu: gpuFlag?.gpu,
          ...(await getAttachSplitParam(flags, client))
        },
    { timeoutMs: EMULATOR_ATTACH_RPC_TIMEOUT_MS, preflightRuntimeId: gpuFlag?.preflightRuntimeId }
  )
  printResult(res, json, (r: unknown) => {
    const result = r as EmulatorAttachResult
    const info = result.info ?? result
    const udid = info?.deviceUdid || device || 'default emulator'
    const stream = info?.streamUrl
    return `Attached to ${udid}${stream ? ` (preview: ${stream})` : ''}`
  })
}
