import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { readReachableCliStatus } from '../runtime/status/reachable-cli-status'
import { getPresentNonBlankStringFlag } from '../arguments/flags'
import {
  ANDROID_GPU_MODES,
  isAndroidGpuMode,
  type AndroidGpuMode
} from '../../shared/emulator/emulator-boot-settings'
import { EMULATOR_ANDROID_GPU_CAPABILITY } from '../../shared/remote-runtime/protocol/emulator-runtime-capabilities'

export async function readAndroidGpuFlag(
  flags: Map<string, string | boolean>,
  device: string | undefined,
  client: RuntimeClient
): Promise<{ gpu: AndroidGpuMode; preflightRuntimeId: string | null } | undefined> {
  const gpu = getPresentNonBlankStringFlag(flags, 'gpu')
  if (gpu === undefined) {
    return undefined
  }
  if (!isAndroidGpuMode(gpu) || !device?.trim()) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Use --gpu ${ANDROID_GPU_MODES.join('|')} with an Android AVD name.`
    )
  }
  const { runtime } = (await readReachableCliStatus(client)).result
  if (!runtime.reachable) {
    throw new RuntimeClientError(
      'runtime_unavailable',
      'Orca could not verify --gpu support, so nothing was started. Retry when the host is reachable.'
    )
  }
  if (!runtime.capabilities?.includes(EMULATOR_ANDROID_GPU_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host does not support --gpu, so nothing was started. Update Orca on that host, or omit --gpu.'
    )
  }
  return { gpu, preflightRuntimeId: runtime.runtimeId }
}
