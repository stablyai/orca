import { runProcessSync } from '@orca/process-host'
import {
  discoverDesktopSessionEnv,
  hasDesktopDisplay,
  localDesktopSessionProbe,
  type DesktopSessionEnv
} from './linux-desktop-session-env'

// The profile pin from pinLaunchUserDataPath; the user manager would not pass it on otherwise.
const FORWARDED_LAUNCH_ENV_KEYS = ['ORCA_USER_DATA_PATH', 'ORCA_DEV_USER_DATA_PATH'] as const

export type DesktopSessionLaunch =
  | { kind: 'not-needed' }
  | { kind: 'launched' }
  | { kind: 'spawn-with-env'; env: NodeJS.ProcessEnv }

/**
 * From a shell with no display (SSH), start Orca in the logged-in desktop session. systemd-run keeps
 * it out of the SSH session's scope, so it survives logout; without it the caller spawns with the env.
 */
export function launchInLinuxDesktopSession(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv
): DesktopSessionLaunch {
  if (process.platform !== 'linux' || hasDesktopDisplay(env)) {
    return { kind: 'not-needed' }
  }
  const session = discoverDesktopSessionEnv(localDesktopSessionProbe())
  if (!session) {
    return { kind: 'not-needed' }
  }
  const forwarded: Record<string, string> = { ...definedEntries(session) }
  for (const key of FORWARDED_LAUNCH_ENV_KEYS) {
    const value = env[key]
    if (value) {
      forwarded[key] = value
    }
  }
  const setenv = Object.entries(forwarded).map(([key, value]) => `--setenv=${key}=${value}`)
  if (startWithSystemdRun([...setenv, '--', command, ...args])) {
    return { kind: 'launched' }
  }
  return { kind: 'spawn-with-env', env: { ...env, ...forwarded } }
}

function definedEntries(session: DesktopSessionEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(session).filter((entry): entry is [string, string] => Boolean(entry[1]))
  )
}

function startWithSystemdRun(args: string[]): boolean {
  try {
    return (
      runProcessSync({
        program: 'systemd-run',
        args: ['--user', '--collect', '--quiet', ...args],
        stdio: 'ignore',
        timeoutMs: 10_000
      }).code === 0
    )
  } catch {
    return false
  }
}
