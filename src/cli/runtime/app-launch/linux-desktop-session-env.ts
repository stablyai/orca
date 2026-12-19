import { runProcessSync } from '@orca/process-host'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const SESSION_ENV_KEYS = [
  'WAYLAND_DISPLAY',
  'DISPLAY',
  'XAUTHORITY',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
  'XDG_SESSION_TYPE',
  'XDG_CURRENT_DESKTOP'
] as const

// Orca's own headless-serve Xvfb displays (see ensure-virtual-display) are never the user's desktop.
const FIRST_MANAGED_VIRTUAL_DISPLAY = 99

type SessionEnvKey = (typeof SESSION_ENV_KEYS)[number]
export type DesktopSessionEnv = Partial<Record<SessionEnvKey, string>>

function isSessionEnvKey(key: string): key is SessionEnvKey {
  return SESSION_ENV_KEYS.some((candidate) => candidate === key)
}

export type DesktopSessionProbe = {
  uid: number
  env: NodeJS.ProcessEnv
  readSystemdUserEnvironment: () => string | null
  listDirectory: (path: string) => string[]
  pathExists: (path: string) => boolean
}

export function hasDesktopDisplay(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.WAYLAND_DISPLAY || env.DISPLAY)
}

/** Lines of `systemctl --user show-environment`; values systemd had to quote are skipped. */
export function parseSystemdUserEnvironment(output: string): DesktopSessionEnv {
  const found: DesktopSessionEnv = {}
  for (const line of output.split('\n')) {
    const separator = line.indexOf('=')
    if (separator <= 0) {
      continue
    }
    const key = line.slice(0, separator)
    const value = line.slice(separator + 1).trim()
    if (isSessionEnvKey(key) && value && !value.startsWith("$'")) {
      found[key] = value
    }
  }
  return found
}

/** The logged-in graphical session's env, for launching Orca from a shell without one (SSH). */
export function discoverDesktopSessionEnv(probe: DesktopSessionProbe): DesktopSessionEnv | null {
  // Desktop sessions import their display into the user manager, so it is the most exact source.
  const systemdOutput = probe.readSystemdUserEnvironment()
  const session = systemdOutput ? parseSystemdUserEnvironment(systemdOutput) : {}
  const runtimeDir =
    session.XDG_RUNTIME_DIR ?? probe.env.XDG_RUNTIME_DIR ?? `/run/user/${probe.uid}`
  session.XDG_RUNTIME_DIR = runtimeDir
  if (!hasDesktopDisplay(session)) {
    const wayland = firstWaylandSocket(probe.listDirectory(runtimeDir))
    const x11 = firstX11Display(probe.listDirectory('/tmp/.X11-unix'))
    if (wayland) {
      session.WAYLAND_DISPLAY = wayland
    }
    if (x11) {
      session.DISPLAY = x11
    }
  }
  if (!hasDesktopDisplay(session)) {
    return null
  }
  const bus = join(runtimeDir, 'bus')
  if (!session.DBUS_SESSION_BUS_ADDRESS && probe.pathExists(bus)) {
    session.DBUS_SESSION_BUS_ADDRESS = `unix:path=${bus}`
  }
  return session
}

function firstWaylandSocket(entries: string[]): string | null {
  return entries.filter((entry) => /^wayland-\d+$/.test(entry)).sort()[0] ?? null
}

function firstX11Display(entries: string[]): string | null {
  const numbers = entries
    .map((entry) => /^X(\d+)$/.exec(entry)?.[1])
    .filter((value): value is string => value !== undefined)
    .map(Number)
    .filter((value) => value < FIRST_MANAGED_VIRTUAL_DISPLAY)
    .sort((a, b) => a - b)
  return numbers.length > 0 ? `:${numbers[0]}` : null
}

export function localDesktopSessionProbe(): DesktopSessionProbe {
  return {
    uid: process.getuid?.() ?? 0,
    env: process.env,
    readSystemdUserEnvironment: () => {
      try {
        const result = runProcessSync({
          program: 'systemctl',
          args: ['--user', 'show-environment'],
          timeoutMs: 3_000
        })
        return result.code === 0 ? result.stdout : null
      } catch {
        return null
      }
    },
    listDirectory: (path) => {
      try {
        return readdirSync(path)
      } catch {
        return []
      }
    },
    pathExists: existsSync
  }
}
