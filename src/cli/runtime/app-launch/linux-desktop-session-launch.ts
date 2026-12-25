import { runProcessSync } from '@orca/process-host'
import {
  discoverDesktopSessionEnv,
  hasDesktopDisplay,
  localDesktopSessionProbe,
  type DesktopSessionEnv
} from './linux-desktop-session-env'

// Profile pin, AppImage identity and dev renderer; the user manager would not pass them on otherwise.
const FORWARDED_LAUNCH_ENV_KEYS = [
  'ORCA_USER_DATA_PATH',
  'ORCA_DEV_USER_DATA_PATH',
  'APPIMAGE',
  'APPDIR',
  'ELECTRON_RENDERER_URL'
] as const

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
  const unitCommand = [command, ...args].map(escapeSystemdDollar)
  if (startWithSystemdRun([...setenv, '--', ...unitCommand], session)) {
    return { kind: 'launched' }
  }
  return { kind: 'spawn-with-env', env: { ...env, ...forwarded } }
}

function definedEntries(session: DesktopSessionEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(session).filter((entry): entry is [string, string] => Boolean(entry[1]))
  )
}

// systemd expands $VAR in a unit's command line; $$ keeps a literal dollar on every version.
function escapeSystemdDollar(value: string): string {
  return value.replaceAll('$', '$$$$')
}

function startWithSystemdRun(args: string[], session: DesktopSessionEnv): boolean {
  try {
    return (
      runProcessSync({
        program: 'systemd-run',
        // exec: report a command that fails to start, so the caller falls back to spawning it.
        // KillMode: the relaunch helper and the terminal daemon must outlive the app's main process.
        args: [
          '--user',
          '--collect',
          '--quiet',
          '--service-type=exec',
          '--property=KillMode=process',
          ...args
        ],
        // systemd-run reaches the user manager through these, which an SSH shell may lack.
        env: {
          ...process.env,
          ...(session.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: session.XDG_RUNTIME_DIR } : {}),
          ...(session.DBUS_SESSION_BUS_ADDRESS
            ? { DBUS_SESSION_BUS_ADDRESS: session.DBUS_SESSION_BUS_ADDRESS }
            : {})
        },
        stdio: 'ignore',
        timeoutMs: 10_000
      }).code === 0
    )
  } catch {
    return false
  }
}
