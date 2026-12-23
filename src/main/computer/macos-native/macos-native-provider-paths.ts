import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot
} from '../../worker-threads/worker-thread-entry-path'

export function macOSComputerUseAppCandidates(): string[] {
  const override = process.env.ORCA_COMPUTER_MACOS_HELPER_APP_PATH
  const layout = currentWorkerEntryLayout(__dirname)
  const packaged = layout.resourcesPath ? [join(layout.resourcesPath, 'Orca Computer Use.app')] : []
  // Resolve dev builds from the bundle dir (never process.cwd()), and omit them in packaged builds.
  const checkoutRoot = resolveDevCheckoutRoot(layout)
  const dev = checkoutRoot
    ? [join(checkoutRoot, 'native/computer-use-macos/.build/release/Orca Computer Use.app')]
    : []
  return [...(override ? [override] : []), ...packaged, ...dev]
}

export function resolveMacOSComputerUseAppPath(): string | null {
  return macOSComputerUseAppCandidates().find((candidate) => existsSync(candidate)) ?? null
}

export function resolveMacOSComputerUseExecutablePath(): string | null {
  const appPath = resolveMacOSComputerUseAppPath()
  if (!appPath) {
    return null
  }
  const executablePath = join(appPath, 'Contents', 'MacOS', 'orca-computer-use-macos')
  return existsSync(executablePath) ? executablePath : null
}
