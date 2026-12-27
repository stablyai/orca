import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { isBunAotExecutable } from '../../../shared/runtime/bun-compiled-executable'
import {
  resolveDesktopBunAotRuntimePath,
  resolveStagedHelperBunAotRuntimePath
} from '../../../shared/runtime/desktop-bun-aot-runtime'
import { macOSComputerUseAppCandidates } from '../macos-native/macos-native-provider-paths'

export type ComputerSidecarRuntime = { execPath: string; env: Record<string, string> }

/** Bun AOT runtime that should host the computer sidecar, or null to fork computer-sidecar.js. */
export async function resolveComputerSidecarRuntime(): Promise<ComputerSidecarRuntime | null> {
  if (isBunAotExecutable()) {
    return { execPath: process.execPath, env: {} }
  }
  const execPath =
    process.platform === 'darwin'
      ? resolveStagedHelperBunAotRuntimePath('macos-computer-sidecar')
      : resolveDesktopBunAotRuntimePath()
  if (process.platform !== 'darwin' || !execPath) {
    return execPath ? { execPath, env: {} } : null
  }
  const helperApp = isRuntimeTrustedByMacOSHelper(execPath) ? await findMacOSHelperApp() : null
  // A Bun sidecar has no resourcesPath, so it cannot find the helper app itself.
  return helperApp ? { execPath, env: { ORCA_COMPUTER_MACOS_HELPER_APP_PATH: helperApp } } : null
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

async function findMacOSHelperApp(): Promise<string | null> {
  for (const candidate of macOSComputerUseAppCandidates()) {
    try {
      await access(candidate)
      return candidate
    } catch {}
  }
  return null
}
