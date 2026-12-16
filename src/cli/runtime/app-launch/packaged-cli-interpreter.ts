import { isAbsolute } from 'node:path'
import { accessSync, constants } from 'node:fs'
import { isBunCompiledExecutable } from '../../../shared/runtime/bun-compiled-executable'
import { RuntimeClientError } from '../connection/types'

const electron = process.env.ORCA_CLI_ELECTRON_EXECUTABLE
delete process.env.ORCA_CLI_ELECTRON_EXECUTABLE
const packagedElectron =
  process.platform === 'darwin' && electron && isAbsolute(electron) ? electron : null

const appRoot = process.env.ORCA_CLI_APP_ROOT
delete process.env.ORCA_CLI_APP_ROOT
// A compiled runtime lives in the profile and its __dirname names the build machine's checkout.
const packagedAppRoot = isBunCompiledExecutable() && appRoot && isAbsolute(appRoot) ? appRoot : null

export function getPackagedElectronExecutable(): string | null {
  return packagedElectron
}

/** `<Resources>/app.asar.unpacked` of the app whose launcher started this compiled runtime. */
export function getPackagedAppRoot(): string | null {
  return packagedAppRoot
}

/** App-owned operations retain the root app's update and process identity. */
export function reenterPackagedElectron(): void {
  if (!packagedElectron) {
    return
  }
  const execve = process.execve
  if (!execve) {
    throw new RuntimeClientError(
      'unsupported_runtime',
      'The installed Orca runtime is unavailable. Reinstall Orca and try again.'
    )
  }
  try {
    accessSync(packagedElectron, constants.X_OK)
    accessSync(process.argv[1], constants.R_OK)
  } catch {
    throw new RuntimeClientError(
      'app_not_found',
      'The installed Orca app is unavailable. Reinstall Orca and try again.'
    )
  }
  execve.call(process, packagedElectron, [packagedElectron, ...process.argv.slice(1)], {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1'
  })
}
