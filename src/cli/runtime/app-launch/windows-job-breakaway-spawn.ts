import type { SpawnOptions } from 'node:child_process'
import { win32 } from 'node:path'
import { buildWindowsEnvironmentBlock } from '@orca/process-host/isolated-detached-spawn'
import { quoteWindowsArgumentLikeLibuv } from '@orca/process-host/windows-command-line'
import { loadWindowsSecurity } from '../../../shared/secure-storage/windows-security-addon'

/** An agent's kill-on-close job would end the app with the agent, and libuv never requests breakaway.
 * False when nothing started. */
export function spawnOutsideWindowsJob(
  command: string,
  args: string[],
  { cwd, env = process.env, shell }: SpawnOptions
): boolean {
  if (process.platform !== 'win32' || shell || !win32.isAbsolute(command)) {
    return false
  }
  try {
    const security = loadWindowsSecurity()
    if ('error' in security || !security.addon.hasNativeExport('spawnDetachedAppIsolated')) {
      return false
    }
    security.addon.spawnDetachedAppIsolated(
      command,
      [command, ...args].map(quoteWindowsArgumentLikeLibuv).join(' '),
      cwd?.toString() ?? '',
      buildWindowsEnvironmentBlock(env),
      () => {}
    )
    return true
  } catch {
    return false
  }
}
