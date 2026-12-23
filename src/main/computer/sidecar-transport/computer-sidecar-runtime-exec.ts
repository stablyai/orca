import { join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { isBunAotExecutable } from '../../../shared/runtime/bun-compiled-executable'
import { resolveDesktopBunAotRuntimePath } from '../../../shared/runtime/desktop-bun-aot-runtime'
import { resolveMacOSComputerUseAppPath } from '../macos-native/macos-native-provider-paths'

/** Bun AOT runtime that should host the computer sidecar, or null to fork computer-sidecar.js. */
export function resolveComputerSidecarRuntimeExec(): string | null {
  if (isBunAotExecutable()) {
    return process.execPath
  }
  const runtime = resolveDesktopBunAotRuntimePath()
  if (process.platform !== 'darwin' || !runtime) {
    return runtime
  }
  return isRuntimeTrustedByMacOSHelper(runtime) && resolveMacOSComputerUseAppPath() ? runtime : null
}

// A release helper only accepts code signed by its own team, and the downloadable runtime is not signed.
function isRuntimeTrustedByMacOSHelper(runtime: string): boolean {
  if (!hasAppEnvironment() || !getAppEnvironment().isPackaged()) {
    return true
  }
  return (
    typeof process.resourcesPath === 'string' &&
    runtime === join(process.resourcesPath, 'runtime', 'bun-aot', 'orca-runtime')
  )
}

/** A Bun sidecar has no resourcesPath, so its parent tells it where the helper app is. */
export function macOSHelperAppPathEnv(): Record<string, string> {
  const appPath = process.platform === 'darwin' ? resolveMacOSComputerUseAppPath() : null
  return appPath ? { ORCA_COMPUTER_MACOS_HELPER_APP_PATH: appPath } : {}
}
