import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import { hasTrustedPackageManagerFor } from './linux-package-install-command'
import type { LinuxRootPackageType } from '../../../shared/updater/update-status-types'

export type LinuxPackageType = LinuxRootPackageType | 'non-root' | 'unusable'

let cachedPackageType: LinuxPackageType | undefined
let pendingPackageTypeRead: Promise<LinuxPackageType> | undefined
let cachedExternallyManaged: boolean | undefined

function warnMarkerUnusable(detail: string): void {
  console.warn(`[updater] linux package-type marker unusable: ${detail}`)
}

function isAbsolutePathString(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && !value.includes('\0') && path.isAbsolute(value)
  )
}

function isInsideDirectory(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return (
    relative.length > 0 &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

export function isLegacyAppImageRuntimeIdentity(identity: {
  appImagePath: unknown
  appDirPath: unknown
  execPath: unknown
  resourcesPath: unknown
}): boolean {
  if (
    !isAbsolutePathString(identity.appImagePath) ||
    !isAbsolutePathString(identity.appDirPath) ||
    !isAbsolutePathString(identity.execPath) ||
    !isAbsolutePathString(identity.resourcesPath)
  ) {
    return false
  }
  return (
    isInsideDirectory(identity.appDirPath, identity.execPath) &&
    isInsideDirectory(identity.appDirPath, identity.resourcesPath)
  )
}

function hasLegacyAppImageRuntimeIdentity(resourcesPath: unknown): boolean {
  return isLegacyAppImageRuntimeIdentity({
    appImagePath: process.env.APPIMAGE,
    appDirPath: process.env.APPDIR,
    execPath: process.execPath,
    resourcesPath
  })
}

function isAppPackaged(): boolean {
  try {
    return Boolean(app?.isPackaged)
  } catch {
    return false
  }
}

function parsePackageTypeMarker(raw: string): LinuxPackageType {
  const value = raw.trim()
  if (value === 'deb' || value === 'rpm') {
    return value
  }
  if (value === 'AppImage') {
    return 'non-root'
  }
  warnMarkerUnusable('marker is not AppImage, deb, or rpm')
  return 'unusable'
}

function resolvePackageTypeReadError(error: unknown, resourcesPath: string): LinuxPackageType {
  const isMissing = (error as NodeJS.ErrnoException)?.code === 'ENOENT'
  if (isMissing && hasLegacyAppImageRuntimeIdentity(resourcesPath)) {
    return 'non-root'
  }
  warnMarkerUnusable(isMissing ? 'marker missing' : 'marker unreadable')
  return 'unusable'
}

function readPackageTypeMarker(): LinuxPackageType {
  if (process.platform !== 'linux' || !isAppPackaged()) {
    return 'non-root'
  }
  const resourcesPath = process.resourcesPath
  if (typeof resourcesPath !== 'string' || resourcesPath.length === 0) {
    warnMarkerUnusable('resourcesPath unavailable')
    return 'unusable'
  }
  try {
    return parsePackageTypeMarker(readFileSync(path.join(resourcesPath, 'package-type'), 'utf8'))
  } catch (error) {
    return resolvePackageTypeReadError(error, resourcesPath)
  }
}

/** Async, memoised marker read for callers on hot or startup paths. */
export function readLinuxPackageType(): Promise<LinuxPackageType> {
  if (process.platform !== 'linux' || !isAppPackaged()) {
    return Promise.resolve('non-root')
  }
  if (cachedPackageType !== undefined) {
    return Promise.resolve(cachedPackageType)
  }
  if (!pendingPackageTypeRead) {
    const resourcesPath = process.resourcesPath
    if (typeof resourcesPath !== 'string' || resourcesPath.length === 0) {
      warnMarkerUnusable('resourcesPath unavailable')
      cachedPackageType = 'unusable'
      return Promise.resolve('unusable')
    }
    pendingPackageTypeRead = readFile(path.join(resourcesPath, 'package-type'), 'utf8')
      .then(parsePackageTypeMarker, (err: unknown) =>
        resolvePackageTypeReadError(err, resourcesPath)
      )
      .then((resolved) => (cachedPackageType = resolved))
  }
  return pendingPackageTypeRead
}

export function getCachedLinuxPackageType(): LinuxPackageType | undefined {
  return process.platform === 'linux'
    ? isAppPackaged()
      ? cachedPackageType
      : 'non-root'
    : undefined
}

/** Packaged Linux builds require a valid marker, except legacy AppImages with a missing marker. */
export function getLinuxPackageType(): LinuxPackageType {
  if (cachedPackageType === undefined) {
    cachedPackageType = readPackageTypeMarker()
  }
  return cachedPackageType
}

export function getLinuxRootPackageType(): LinuxRootPackageType | null {
  const packageType = getLinuxPackageType()
  return packageType === 'deb' || packageType === 'rpm' ? packageType : null
}

// electron-builder's deb.packageName. dpkg writes this list for every package it installs.
const DPKG_FILE_LIST = '/var/lib/dpkg/info/orca-ide.list'

/** Repackagers can inherit deb/rpm markers; require the same manager discovery used for installation. */
export function isExternallyManagedLinuxInstall(): boolean {
  if (cachedExternallyManaged === undefined) {
    const packageType = getLinuxRootPackageType()
    cachedExternallyManaged =
      packageType !== null &&
      (!hasTrustedPackageManagerFor(packageType) ||
        // Why: Arch ships dpkg, and a pacman package built from our .deb keeps the deb marker.
        // `dpkg -i` there unpacks over pacman's files before its dependency check fails.
        (packageType === 'deb' && !existsSync(DPKG_FILE_LIST)))
  }
  return cachedExternallyManaged
}
