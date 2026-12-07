import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot
} from '../../worker-threads/worker-thread-entry-path'

export type DesktopScriptPlatform = 'linux' | 'windows'

export function desktopScriptPlatform(): DesktopScriptPlatform | null {
  if (process.platform === 'linux') {
    return 'linux'
  }
  if (process.platform === 'win32') {
    return 'windows'
  }
  return null
}

export function resolveDesktopScriptProviderPath(
  platform = desktopScriptPlatform()
): string | null {
  const override = process.env.ORCA_COMPUTER_DESKTOP_SCRIPT_PROVIDER_PATH
  if (override && existsSync(override)) {
    return override
  }
  if (!platform) {
    return null
  }

  const filename = platform === 'windows' ? 'runtime.ps1' : 'runtime.py'
  const directory = platform === 'windows' ? 'computer-use-windows' : 'computer-use-linux'
  const sourceDirectory =
    platform === 'windows' ? 'native/computer-use-windows' : 'native/computer-use-linux'
  const layout = currentWorkerEntryLayout(__dirname)
  const packaged = layout.resourcesPath ? [join(layout.resourcesPath, directory, filename)] : []
  // orcad has no resourcesPath; its bundled sidecar (this module's main bundle dir) holds the runtimes.
  const bundled = join(layout.moduleDir, directory, filename)
  // Resolve dev scripts from the bundle dir (never process.cwd()), and omit them in packaged builds.
  const checkoutRoot = resolveDevCheckoutRoot(layout)
  const dev = checkoutRoot ? [join(checkoutRoot, sourceDirectory, filename)] : []
  const candidates = [...packaged, bundled, ...dev]

  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null
}
