import { platform } from 'node:os'
import type { AndroidGpuMode } from '../../../shared/emulator/emulator-boot-settings'

/** `-gpu` values to launch with, in order; undefined keeps the AVD's renderer. Each later one runs
 *  only if the launch before it exits before the AVD boots. */
export function androidGpuLaunches(
  mode: AndroidGpuMode = 'auto',
  hostPlatform: NodeJS.Platform = platform()
): readonly [string | undefined, ...(string | undefined)[]] {
  if (mode === 'host') {
    return ['host']
  }
  return mode === 'auto' && hostPlatform === 'darwin' ? ['host', undefined] : [undefined]
}
