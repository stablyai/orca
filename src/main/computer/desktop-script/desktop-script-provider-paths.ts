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
<<<<<<< HEAD
  const override = process.env.TOPO_COMPUTER_DESKTOP_SCRIPT_PROVIDER_PATH
=======
  const override = process.env[DESKTOP_SCRIPT_PROVIDER_PATH_ENV]
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  if (override && existsSync(override)) {
    return override
  }
  if (!platform) {
    return null
  }

  const relativePath = desktopScriptProviderRelativePath(platform)
  const layout = currentWorkerEntryLayout(__dirname)
<<<<<<< HEAD
  const packaged = layout.resourcesPath ? [join(layout.resourcesPath, directory, filename)] : []
  // topod has no resourcesPath; its bundled sidecar (this module's main bundle dir) holds the runtimes.
  const bundled = join(layout.moduleDir, directory, filename)
=======
  const packaged = layout.resourcesPath
    ? [packagedDesktopScriptProviderPath(layout.resourcesPath, platform)]
    : []
  // orcad has no resourcesPath; its bundled sidecar (this module's main bundle dir) holds the runtimes.
  const bundled = join(layout.moduleDir, relativePath)
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  // Resolve dev scripts from the bundle dir (never process.cwd()), and omit them in packaged builds.
  const checkoutRoot = resolveDevCheckoutRoot(layout)
  const dev = checkoutRoot ? [join(checkoutRoot, 'native', relativePath)] : []
  const candidates = [...packaged, bundled, ...dev]

  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null
}
