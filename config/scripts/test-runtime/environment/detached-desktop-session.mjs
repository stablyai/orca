import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'

/**
 * Overrides that keep a test app, and the agents it starts, out of this desktop's keyring (Linux).
 * @param {NodeJS.ProcessEnv} env
 * @param {string} parentDir
 * @returns {Record<string, string>}
 */
export function detachedDesktopSession(env, parentDir) {
  if (process.platform !== 'linux') {
    return {}
  }
  const runtimeDir = path.join(parentDir, 'xdg-runtime')
  mkdirSync(runtimeDir, { recursive: true, mode: 0o700 })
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
