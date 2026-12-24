import { spawn, type SpawnOptions } from 'node:child_process'
import { launchInLinuxDesktopSession } from './linux-desktop-session-launch'

export function spawnDesktopApp(
  command: string,
  args: string[],
  options: SpawnOptions & { env: NodeJS.ProcessEnv }
): void {
  const sessionLaunch = launchInLinuxDesktopSession(command, args, options.env)
  if (sessionLaunch.kind === 'launched') {
    return
  }
  spawnDetached(command, args, {
    ...options,
    ...(sessionLaunch.kind === 'spawn-with-env' ? { env: sessionLaunch.env } : {})
  })
}

export function spawnDetached(command: string, args: string[], options: SpawnOptions): void {
  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
    ...options
  })
  // Handle asynchronous spawn errors; openOrca reports startup failure via its timeout.
  child.once('error', () => {})
  child.unref()
}
