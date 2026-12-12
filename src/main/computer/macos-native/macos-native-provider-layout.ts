import { join } from 'node:path'

// Pure path layout, kept free of fs probes so Electron main can import it without the provider resolver.

export const MACOS_COMPUTER_USE_APP_PATH_ENV = 'ORCA_COMPUTER_MACOS_HELPER_APP_PATH'

export function packagedMacOSComputerUseAppPath(resourcesPath: string): string {
  return join(resourcesPath, 'Orca Computer Use.app')
}
