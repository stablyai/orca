import { mkdirSync } from 'node:fs'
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
  const { WAYLAND_DISPLAY: display, XDG_RUNTIME_DIR: desktopRuntimeDir } = env
  return {
    XDG_RUNTIME_DIR: runtimeDir,
    // An unset or `disabled:` address makes keyring clients try /run/user/<uid>/bus.
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtimeDir}/no-session-bus`,
    ...(display && desktopRuntimeDir
      ? { WAYLAND_DISPLAY: path.resolve(desktopRuntimeDir, display) }
      : {})
  }
}
