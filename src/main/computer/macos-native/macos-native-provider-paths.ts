import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot
} from '../../worker-threads/worker-thread-entry-path'

export const MACOS_COMPUTER_USE_APP_PATH_ENV = 'ORCA_COMPUTER_MACOS_HELPER_APP_PATH'

export function packagedMacOSComputerUseAppPath(resourcesPath: string): string {
  return join(resourcesPath, 'Orca Computer Use.app')
}

export function resolveMacOSComputerUseAppPath(): string | null {
  const override = process.env[MACOS_COMPUTER_USE_APP_PATH_ENV]
  if (override && existsSync(override)) {
    return override
  }

  const layout = currentWorkerEntryLayout(__dirname)
  const packaged = layout.resourcesPath
    ? [packagedMacOSComputerUseAppPath(layout.resourcesPath)]
    : []
  // Resolve dev builds from the bundle dir (never process.cwd()), and omit them in packaged builds.
  const checkoutRoot = resolveDevCheckoutRoot(layout)
  const dev = checkoutRoot
    ? [join(checkoutRoot, 'native/computer-use-macos/.build/release/Orca Computer Use.app')]
    : []
  const candidates = [...packaged, ...dev]

  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null
}

export function resolveMacOSComputerUseExecutablePath(): string | null {
  const appPath = resolveMacOSComputerUseAppPath()
  if (!appPath) {
    return null
  }
  const executablePath = join(appPath, 'Contents', 'MacOS', 'orca-computer-use-macos')
  return existsSync(executablePath) ? executablePath : null
}
