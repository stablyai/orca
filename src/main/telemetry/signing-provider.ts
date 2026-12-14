import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'

export type WindowsSigningProvider = 'signpath' | 'azure' | 'unsigned'

let cachedProvider: WindowsSigningProvider | null = null

export function parseWindowsSigningProvider(raw: unknown): WindowsSigningProvider {
  if (raw === 'signpath' || raw === 'azure' || raw === 'unsigned') {
    return raw
  }
  return 'unsigned'
}

function readMarkerFromAppPath(appPath: string | null): WindowsSigningProvider {
  if (!appPath) {
    return 'unsigned'
  }
  try {
    const raw = readFileSync(join(appPath, 'package.json'), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && 'orcaSigningProvider' in parsed) {
      return parseWindowsSigningProvider(parsed.orcaSigningProvider)
    }
  } catch {
    // Missing or unreadable packaged metadata falls back to unsigned without impacting telemetry.
  }
  return 'unsigned'
}

/** Lazily reads the build-time Windows signing provider stamped in app.asar/package.json. */
export function readWindowsSigningProvider(options?: {
  platform?: NodeJS.Platform
  appPath?: string | null
}): WindowsSigningProvider | undefined {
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
  const appEnv = hasAppEnvironment() ? getAppEnvironment() : null
  const appPath = typeof appEnv?.getAppPath === 'function' ? appEnv.getAppPath() : null
  cachedProvider = readMarkerFromAppPath(appPath)
  return cachedProvider
}

export function _resetWindowsSigningProviderCacheForTests(): void {
  cachedProvider = null
}
