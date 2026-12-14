import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'

export type WindowsSigningProvider = 'signpath' | 'azure' | 'unsigned'

let cachedProvider: WindowsSigningProvider | null = null
let pendingRead: Promise<WindowsSigningProvider> | null = null

export function parseWindowsSigningProvider(raw: unknown): WindowsSigningProvider {
  if (raw === 'signpath' || raw === 'azure' || raw === 'unsigned') {
    return raw
  }
  return 'unsigned'
}

async function readMarkerFromAppPath(appPath: string | null): Promise<WindowsSigningProvider> {
  if (!appPath) {
    return 'unsigned'
  }
  try {
    const raw = await readFile(join(appPath, 'package.json'), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && 'orcaSigningProvider' in parsed) {
      return parseWindowsSigningProvider(parsed.orcaSigningProvider)
    }
  } catch {
    // Missing or unreadable packaged metadata falls back to unsigned without impacting telemetry.
  }
  return 'unsigned'
}

/** Asynchronously reads the build-time Windows signing provider stamped in app.asar/package.json. */
export async function readWindowsSigningProvider(options?: {
  platform?: NodeJS.Platform
  appPath?: string | null
}): Promise<WindowsSigningProvider | undefined> {
  const platform = options?.platform ?? process.platform
  if (platform !== 'win32') {
    return undefined
  }
  if (options && 'appPath' in options) {
    return readMarkerFromAppPath(options.appPath ?? null)
  }
  if (cachedProvider !== null) {
    return cachedProvider
  }
  if (!pendingRead) {
    const appEnv = hasAppEnvironment() ? getAppEnvironment() : null
    const appPath = typeof appEnv?.getAppPath === 'function' ? appEnv.getAppPath() : null
    pendingRead = readMarkerFromAppPath(appPath).then((provider) => {
      cachedProvider = provider
      return provider
    })
  }
  return pendingRead
}

export function warmWindowsSigningProvider(): void {
  if (process.platform === 'win32' && cachedProvider === null && !pendingRead) {
    void readWindowsSigningProvider()
  }
}

export function getCachedWindowsSigningProvider(
  platform: NodeJS.Platform = process.platform
): WindowsSigningProvider | undefined {
  if (platform !== 'win32') {
    return undefined
  }
  return cachedProvider ?? undefined
}

export function _resetWindowsSigningProviderCacheForTests(): void {
  cachedProvider = null
  pendingRead = null
}
