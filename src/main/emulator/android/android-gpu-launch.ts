import { platform } from 'node:os'
import type { AndroidGpuMode } from '../../../shared/emulator/emulator-boot-settings'
import { readAvdConfig } from './android-avd-config'

/** `-gpu` values to launch with, in order; undefined keeps the AVD's renderer. Each later one runs
 *  only if the launch before it exits before the AVD boots. */
export async function androidGpuLaunches(
  avdName: string,
  mode: AndroidGpuMode = 'auto',
  hostPlatform: NodeJS.Platform = platform()
): Promise<readonly [string | undefined, ...(string | undefined)[]]> {
  if (mode === 'host') {
    return ['host']
  }
  return mode === 'auto' && hostPlatform === 'darwin' && (await leavesRendererOpen(avdName))
    ? ['host', undefined]
    : [undefined]
}

// hw.gpu.enabled is not a choice: avdmanager writes `no` by default and the emulator ignores it.
async function leavesRendererOpen(avdName: string): Promise<boolean> {
  const config = await readAvdConfig(avdName)
  return config !== null && (config.get('hw.gpu.mode') ?? 'auto') === 'auto'
}
