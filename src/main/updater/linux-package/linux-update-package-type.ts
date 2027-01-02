import { readFileSync } from 'node:fs'
import { access, open } from 'node:fs/promises'
import path from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  isPrereleaseAppVersion,
  isValidAppVersion
} from '#shared/app-lifecycle/identity/app-version'
import { hasTrustedPackageManagerFor } from './linux-package-install-command'
import { isLinuxRepoConfigured } from './linux-repo-detection'
import type { LinuxRootPackageType } from '#shared/updater/update-status-types'

export type LinuxPackageType = LinuxRootPackageType | 'non-root' | 'unusable'

export type LinuxExternallyManagedOptions = {
  version?: string
  isRoutineRelease?: boolean
}

const MARKER_MAX_BYTES = 256
let cachedPackageType: LinuxPackageType | undefined
let pendingPackageTypeRead: Promise<LinuxPackageType> | undefined
let pendingRepackagedCheck: Promise<boolean> | undefined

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

const isAppPackaged = (): boolean =>
  hasAppEnvironment() && Boolean(getAppEnvironment().isPackaged?.())

const parseMarker = (raw: string): LinuxPackageType => {
  const value = raw.trim()
  return value === 'deb' || value === 'rpm'
    ? value
    : value === 'AppImage'
      ? 'non-root'
      : (warnMarkerUnusable('marker is not AppImage, deb, or rpm'), 'unusable')
}

function parseMarkerBuffer(buf: Buffer, bytesRead: number): LinuxPackageType {
  if (bytesRead > MARKER_MAX_BYTES) {
    warnMarkerUnusable(`marker exceeds ${MARKER_MAX_BYTES} bytes`)
    return 'unusable'
  }
  return parseMarker(buf.subarray(0, bytesRead).toString('utf8'))
}

function markerReadError(error: unknown, resourcesPath: string): LinuxPackageType {
  const missing =
    typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
  return missing && hasLegacyAppImageRuntimeIdentity(resourcesPath)
    ? 'non-root'
    : (warnMarkerUnusable(missing ? 'marker missing' : 'marker unreadable'), 'unusable')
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
    const buf = readFileSync(path.join(resourcesPath, 'package-type'))
    return parseMarkerBuffer(buf, buf.length)
  } catch (error) {
    return markerReadError(error, resourcesPath)
  }
}

/** Async, bounded, memoised marker read for callers on hot or startup paths. */
export function readLinuxPackageType(): Promise<LinuxPackageType> {
  if (cachedPackageType !== undefined) {
    return Promise.resolve(cachedPackageType)
  }
  if (process.platform !== 'linux' || !isAppPackaged()) {
    return Promise.resolve('non-root')
  }
  const resourcesPath = process.resourcesPath
  if (typeof resourcesPath !== 'string' || resourcesPath.length === 0) {
    warnMarkerUnusable('resourcesPath unavailable')
    return Promise.resolve((cachedPackageType = 'unusable'))
  }
  return (pendingPackageTypeRead ??= open(path.join(resourcesPath, 'package-type'), 'r')
    .then(async (h) => {
      try {
        const buf = Buffer.allocUnsafe(MARKER_MAX_BYTES + 1)
        let totalRead = 0
        while (totalRead <= MARKER_MAX_BYTES) {
          const { bytesRead } = await h.read(buf, totalRead, buf.length - totalRead, null)
          if (bytesRead === 0) {
            break
          }
          totalRead += bytesRead
        }
        return parseMarkerBuffer(buf, totalRead)
      } finally {
        await h.close().catch(() => undefined)
      }
    })
    .catch((error: unknown) => markerReadError(error, resourcesPath))
    .then((v) => (cachedPackageType ??= v)))
}

/** Undefined until something has read the marker; never reads it itself. */
export const knownLinuxPackageType = (): LinuxPackageType | undefined => cachedPackageType

/** Packaged Linux builds require a valid marker, except legacy AppImages with a missing marker. */
export function getLinuxPackageType(): LinuxPackageType {
  return (cachedPackageType ??= readPackageTypeMarker())
}

export function getLinuxRootPackageType(): LinuxRootPackageType | null {
  const packageType = getLinuxPackageType()
  return packageType === 'deb' || packageType === 'rpm' ? packageType : null
}

// electron-builder's deb.packageName. dpkg writes this list for every package it installs.
const DPKG_FILE_LIST = '/var/lib/dpkg/info/orca-ide.list'

/** Repackagers can inherit deb/rpm markers; require the same manager discovery used for installation. */
export function isRepackagedLinuxInstall(): Promise<boolean> {
  return (pendingRepackagedCheck ??= readLinuxPackageType().then(async (packageType) => {
    if (packageType !== 'deb' && packageType !== 'rpm') {
      return false
    }
    if (!(await hasTrustedPackageManagerFor(packageType))) {
      return true
    }
    if (packageType === 'deb') {
      // Why: Arch ships dpkg, and a pacman package built from our .deb keeps the deb marker.
      // `dpkg -i` there unpacks over pacman's files before its dependency check fails.
      const hasDpkgList = await access(DPKG_FILE_LIST)
        .then(() => true)
        .catch(() => false)
      return !hasDpkgList
    }
    return false
  }))
}

/** True when the OS package manager owns updates (repackaged builds, or routine stable offers with a configured repo). */
export async function isExternallyManagedLinuxInstall(
  options: LinuxExternallyManagedOptions = {}
): Promise<boolean> {
  const packageType = await readLinuxPackageType()
  if (packageType !== 'deb' && packageType !== 'rpm') {
    return false
  }
  if (await isRepackagedLinuxInstall()) {
    return true
  }
  const { version, isRoutineRelease = true } = options
  if (
    !isRoutineRelease ||
    (version !== undefined && (!isValidAppVersion(version) || isPrereleaseAppVersion(version)))
  ) {
    return false
  }
  return isLinuxRepoConfigured(packageType)
}
