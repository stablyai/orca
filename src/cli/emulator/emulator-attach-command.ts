import { EMULATOR_ATTACH_RPC_TIMEOUT_MS } from '../../shared/emulator/emulator-attach-timeouts'
import { EMULATOR_EXCLUSIVE_ATTACH_CAPABILITY } from '../../shared/remote-runtime/protocol/emulator-runtime-capabilities'
import type { HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { readReachableCliStatus } from '../runtime/status/reachable-cli-status'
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

// Older hosts always shared the device, so attach still works there.
async function noteIfHostCannotCheckUse(client: RuntimeClient): Promise<void> {
  const { runtime } = (await readReachableCliStatus(client)).result
  if (runtime.reachable && !runtime.capabilities?.includes(EMULATOR_EXCLUSIVE_ATTACH_CAPABILITY)) {
    console.error(
      'Note: this Orca host is too old to check whether another workspace is using the device, so it may be shared.'
    )
  }
}

export async function attachEmulator({ flags, client, cwd, json }: HandlerContext): Promise<void> {
  const { device, worktree } = await getEmulatorCommandTarget(flags, cwd, client)
  const gpuFlag = await readAndroidGpuFlag(flags, device, client)
  const focus = flags.get('focus') === true
  const exclusive = flags.get('share') !== true
  if (exclusive && worktree) {
    await noteIfHostCannotCheckUse(client)
  }
  // Cold boots and wedged-simulator recovery can exceed the normal RPC timeout.
  const res = await client.call(
    'emulator.attach',
    {
      device,
      worktree,
      focus,
      exclusive,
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
