import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { LOCAL_BUILD_COMPATIBILITY_CONTRACT } from '../../../shared/remote-runtime/orcad-distribution/local-build-compatibility-contract'

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined
  }
  return typeof error.code === 'string' ? error.code : undefined
}

function resolveMacAppBundlePath(execPath: string): string | null {
  const macosDir = path.dirname(execPath)
  const contentsDir = path.dirname(macosDir)
  const bundlePath = path.dirname(contentsDir)
  const bundleName = path.basename(bundlePath)
  if (
    path.basename(macosDir) !== 'MacOS' ||
    path.basename(contentsDir) !== 'Contents' ||
    bundleName.length <= 4 ||
    !bundleName.toLowerCase().endsWith('.app')
  ) {
    return null
  }
  return bundlePath
}

function readPathDev(targetPath: string): { ok: true; dev: number } | { ok: false; code?: string } {
  try {
    return { ok: true, dev: statSync(targetPath).dev }
  } catch (error) {
    return { ok: false, code: getErrorCode(error) }
  }
}

function resolveExistingAncestorDev(targetPath: string): number | null {
  let current = path.resolve(targetPath)
  for (;;) {
    const result = readPathDev(current)
    if (result.ok) {
      return result.dev
    }
    if (result.code !== 'ENOENT' && result.code !== 'ENOTDIR') {
      return null
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return null
    }
    current = parent
  }
}

/** True when a packaged macOS app bundle or its parent directory is on a different volume than Squirrel's ShipIt cache. */
export function isMacCrossVolumeInstall(): boolean {
  if (process.platform !== 'darwin') {
    return false
  }
  const bundlePath = resolveMacAppBundlePath(process.execPath)
  if (!bundlePath) {
    return false
  }
  const bundleStat = readPathDev(bundlePath)
  if (!bundleStat.ok) {
    return false
  }
  const parentStat = readPathDev(path.dirname(bundlePath))
  const bundleParentDev = parentStat.ok ? parentStat.dev : null
  const shipItCacheDir = path.join(
    homedir(),
    'Library',
    'Caches',
    `${LOCAL_BUILD_COMPATIBILITY_CONTRACT.appId}.ShipIt`
  )
  const cacheDev = resolveExistingAncestorDev(shipItCacheDir)
  if (cacheDev === null) {
    return false
  }
  return bundleStat.dev !== cacheDev || (bundleParentDev !== null && bundleParentDev !== cacheDev)
}
