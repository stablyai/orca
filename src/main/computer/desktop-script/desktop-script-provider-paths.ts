import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot
} from '../../worker-threads/worker-thread-entry-path'
import {
  DESKTOP_SCRIPT_PROVIDER_PATH_ENV,
  desktopScriptPlatform,
  desktopScriptProviderRelativePath,
  packagedDesktopScriptProviderPath
} from './desktop-script-provider-layout'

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

  const relativePath = desktopScriptProviderRelativePath(platform)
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
