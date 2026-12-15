import { join } from 'node:path'

// Pure path layout, kept free of fs probes so Electron main can import it without the worker-side resolver.

export type DesktopScriptPlatform = 'linux' | 'windows'

export const DESKTOP_SCRIPT_PROVIDER_PATH_ENV = 'ORCA_COMPUTER_DESKTOP_SCRIPT_PROVIDER_PATH'

export function desktopScriptPlatform(
  platform: NodeJS.Platform = process.platform
): DesktopScriptPlatform | null {
  if (platform === 'linux') {
    return 'linux'
  }
  if (platform === 'win32') {
    return 'windows'
  }
  return null
}

export function desktopScriptProviderRelativePath(platform: DesktopScriptPlatform): string {
  return platform === 'windows'
    ? join('computer-use-windows', 'runtime.ps1')
    : join('computer-use-linux', 'runtime.py')
}

export function packagedDesktopScriptProviderPath(
  resourcesPath: string,
  platform: DesktopScriptPlatform
): string {
  return join(resourcesPath, desktopScriptProviderRelativePath(platform))
}
