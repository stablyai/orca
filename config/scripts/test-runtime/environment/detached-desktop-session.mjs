import { chmodSync, existsSync, lstatSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

/**
 * Overrides that keep a test app, and the agents it starts, out of this desktop's keyring (Linux).
 * @param {NodeJS.ProcessEnv} env
 * @returns {Record<string, string>}
 */
export function detachedDesktopSession(env) {
  if (process.platform !== 'linux') {
    return {}
  }
  const runtimeDir = sharedTestRuntimeDir()
  const waylandSocket = desktopWaylandSocket(env)
  // X clients look in HOME by default, which callers move.
  const xCookies = env.DISPLAY && !env.XAUTHORITY && env.HOME && path.join(env.HOME, '.Xauthority')
  return {
    XDG_RUNTIME_DIR: runtimeDir,
    // An unset or `disabled:` address makes keyring clients try /run/user/<uid>/bus.
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtimeDir}/no-session-bus`,
    ...(waylandSocket ? { WAYLAND_DISPLAY: waylandSocket } : {}),
    ...(xCookies && existsSync(xCookies) ? { XAUTHORITY: path.resolve(xCookies) } : {})
  }
}

/** Outlives each test profile: `serve` apps share one Xvfb, whose cookie file is in here. */
function sharedTestRuntimeDir() {
  const uid = process.getuid?.()
  const dir = path.join(tmpdir(), `orca-test-runtime-${uid}`)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir)
  if (!stat.isDirectory() || stat.uid !== uid) {
    throw new Error(`${dir} is not a directory of this user`)
  }
  chmodSync(dir, 0o700)
  return dir
}

/** @param {NodeJS.ProcessEnv} env */
function desktopWaylandSocket(env) {
  const { WAYLAND_DISPLAY: display, XDG_RUNTIME_DIR: runtimeDir } = env
  if (!runtimeDir) {
    return undefined
  }
  if (display !== undefined) {
    return display && path.resolve(runtimeDir, display)
  }
  // Only in a Wayland session: Orca takes a set WAYLAND_DISPLAY for one.
  const isWayland = [env.XDG_SESSION_TYPE, env.ELECTRON_OZONE_PLATFORM_HINT].includes('wayland')
  const defaultSocket = path.resolve(runtimeDir, 'wayland-0')
  return isWayland && existsSync(defaultSocket) ? defaultSocket : undefined
}
