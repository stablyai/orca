import { setSpawnedChildProcessPolicy } from '@orca/process-host/native-process-spawn'
import { errorMessage } from '#shared/errors/error-message'
import { installSiblingRequire } from '#shared/runtime/install-sibling-require'
import type * as WindowsPower from '@orca/windows-power'

type WindowsProcessPowerResult = {
  readonly throttlingDisabled: boolean
  readonly priorityRaised: boolean
}

type ProcessPowerAddon = Pick<
  typeof WindowsPower,
  'optOutOfPowerThrottling' | 'optOutOfPowerThrottlingForProcess'
>

const NO_POWER_CHANGE: WindowsProcessPowerResult = Object.freeze({
  throttlingDisabled: false,
  priorityRaised: false
})

const requireFromMain = installSiblingRequire(__filename)
let cachedAddon: ProcessPowerAddon | undefined
let warnedUnavailable = false

function warnAddonUnavailable(detail: string): void {
  if (warnedUnavailable) {
    return
  }
  warnedUnavailable = true
  console.warn(`[startup] Windows power throttling opt-out unavailable: ${detail}`)
}

function isProcessPowerAddon(value: unknown): value is ProcessPowerAddon {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('optOutOfPowerThrottling' in value) ||
    typeof value.optOutOfPowerThrottling !== 'function' ||
    !('optOutOfPowerThrottlingForProcess' in value) ||
    typeof value.optOutOfPowerThrottlingForProcess !== 'function'
  ) {
    return false
  }
  if ('hasNativeExport' in value) {
    return (
      typeof value.hasNativeExport === 'function' &&
      value.hasNativeExport('optOutOfPowerThrottling') === true &&
      value.hasNativeExport('optOutOfPowerThrottlingForProcess') === true
    )
  }
  return true
}

function loadProcessPowerAddon(): ProcessPowerAddon | null {
  if (cachedAddon !== undefined) {
    return cachedAddon
  }
  try {
    const loaded: unknown = requireFromMain('@orca/windows-power')
    if (isProcessPowerAddon(loaded)) {
      cachedAddon = loaded
      return cachedAddon
    }
    warnAddonUnavailable('the windows-power addon build is stale')
  } catch (error) {
    warnAddonUnavailable(`the windows-power addon could not be loaded (${errorMessage(error)})`)
  }
  return null
}

/** Opt this process out of Windows EcoQoS and raise an inherited idle priority class; no-op off Windows. */
function optOutOfWindowsPowerThrottling(
  platform: NodeJS.Platform = process.platform
): WindowsProcessPowerResult {
  if (platform !== 'win32') {
    return NO_POWER_CHANGE
  }
  try {
    const addon = loadProcessPowerAddon()
    return addon?.optOutOfPowerThrottling() ?? NO_POWER_CHANGE
  } catch (error) {
    warnAddonUnavailable(`the opt-out call failed (${errorMessage(error)})`)
    return NO_POWER_CHANGE
  }
}

/** Same opt-out for one child process; exited or protected processes are ignored. */
export function optOutOfWindowsPowerThrottlingForProcess(
  pid: number | undefined,
  platform: NodeJS.Platform = process.platform
): WindowsProcessPowerResult {
  if (platform !== 'win32' || !pid || !Number.isInteger(pid) || pid <= 0) {
    return NO_POWER_CHANGE
  }
  try {
    const addon = loadProcessPowerAddon()
    return addon?.optOutOfPowerThrottlingForProcess(pid) ?? NO_POWER_CHANGE
  } catch (error) {
    warnAddonUnavailable(`the child opt-out call failed (${errorMessage(error)})`)
    return NO_POWER_CHANGE
  }
}

/**
 * Keeps this host and every child spawned through @orca/process-host out of Windows EcoQoS.
 * Idempotent; off Windows it installs nothing.
 */
export function installWindowsProcessPerformancePolicy(
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== 'win32') {
    return
  }
  optOutOfWindowsPowerThrottling(platform)
  setSpawnedChildProcessPolicy((pid) => {
    optOutOfWindowsPowerThrottlingForProcess(pid, platform)
  })
}
