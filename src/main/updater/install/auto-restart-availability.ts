import type { AutoRestartAfterUpdateAvailability } from '#shared/updater/update-status-types'
import type { LinuxPackageType } from '../linux-package/linux-update-package-type'
import { isWindowsProtectedInstallDirectory } from './windows-protected-install-dir'

/** Whether automatic idle restarts can run on this installation without user or admin intervention. */
export function resolveAutoRestartAfterUpdateAvailability(input: {
  platform: NodeJS.Platform
  execPath: string
  env?: NodeJS.ProcessEnv
  linuxPackageType: LinuxPackageType
}): AutoRestartAfterUpdateAvailability {
  if (input.platform === 'win32' && isWindowsProtectedInstallDirectory(input.execPath, input.env)) {
    return { supported: false, reason: 'windows-program-files' }
  }
  if (input.linuxPackageType !== 'non-root') {
    return { supported: false, reason: 'unsupported-linux-package' }
  }
  return { supported: true }
}
