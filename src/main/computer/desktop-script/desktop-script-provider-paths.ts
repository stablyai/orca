import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot
} from '../../worker-threads/worker-thread-entry-path'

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

function providerRelativePath(platform: DesktopScriptPlatform): string {
  return platform === 'windows'
    ? join('computer-use-windows', 'runtime.ps1')
    : join('computer-use-linux', 'runtime.py')
}

export function packagedDesktopScriptProviderPath(
  resourcesPath: string,
  platform: DesktopScriptPlatform
): string {
  return join(resourcesPath, providerRelativePath(platform))
}

export function resolveDesktopScriptProviderPath(
  platform = desktopScriptPlatform()
): string | null {
  const override = process.env[DESKTOP_SCRIPT_PROVIDER_PATH_ENV]
  if (override && existsSync(override)) {
    return override
  }
  if (!platform) {
    return null
  }

  const relativePath = providerRelativePath(platform)
  const layout = currentWorkerEntryLayout(__dirname)
  const packaged = layout.resourcesPath
    ? [packagedDesktopScriptProviderPath(layout.resourcesPath, platform)]
    : []
  // orcad has no resourcesPath; its bundled sidecar (this module's main bundle dir) holds the runtimes.
  const bundled = join(layout.moduleDir, relativePath)
  // Resolve dev scripts from the bundle dir (never process.cwd()), and omit them in packaged builds.
  const checkoutRoot = resolveDevCheckoutRoot(layout)
  const dev = checkoutRoot ? [join(checkoutRoot, 'native', relativePath)] : []
  const candidates = [...packaged, bundled, ...dev]

  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null
}
