import { existsSync, readFileSync } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import {
  hasTrustedPackageManagerFor,
  probeTrustedPackageManager
} from './linux-package-install-command'
import type { LinuxRootPackageType } from '../../../shared/updater/update-status-types'

export type LinuxPackageType = LinuxRootPackageType | 'non-root' | 'unusable'

let cachedPackageType: LinuxPackageType | undefined
let cachedExternallyManaged: boolean | undefined
let externalOwnershipProbe: Promise<boolean> | undefined

function warnMarkerUnusable(detail: string): void {
  console.warn(`[updater] linux package-type marker unusable: ${detail}`)
}

async function probeLinuxPackageType(): Promise<LinuxPackageType> {
  if (cachedPackageType !== undefined) {
    return cachedPackageType
  }
  const location = getPackageTypeMarkerLocation()
  if (typeof location === 'string') {
    return (cachedPackageType = location)
  }
  const packageType = await readFile(location.markerPath, 'utf8').then(
    parsePackageTypeMarker,
    (error) => handlePackageTypeMarkerError(error, location.resourcesPath)
  )
  return (cachedPackageType ??= packageType)
}

export async function probeExternallyManagedLinuxInstall(): Promise<boolean> {
  if (cachedExternallyManaged !== undefined) {
    return cachedExternallyManaged
  }
  externalOwnershipProbe ??= (async () => {
    const type = await probeLinuxPackageType()
    const externallyManaged =
      (type === 'deb' || type === 'rpm') &&
      (!(await probeTrustedPackageManager(type)) ||
        (type === 'deb' &&
          !(await access(DPKG_FILE_LIST).then(
            () => true,
            () => false
          ))))
    return (cachedExternallyManaged ??= externallyManaged)
  })()
  return externalOwnershipProbe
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

function getPackageTypeMarkerLocation():
  | { resourcesPath: string; markerPath: string }
  | LinuxPackageType {
  if (process.platform !== 'linux' || !app.isPackaged) {
    return 'non-root'
  }
  const resourcesPath = process.resourcesPath
  if (typeof resourcesPath !== 'string' || resourcesPath.length === 0) {
    warnMarkerUnusable('resourcesPath unavailable')
    return 'unusable'
  }
  return { resourcesPath, markerPath: path.join(resourcesPath, 'package-type') }
}

function handlePackageTypeMarkerError(error: unknown, resourcesPath: string): LinuxPackageType {
  const missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT'
  if (missing && hasLegacyAppImageRuntimeIdentity(resourcesPath)) {
    return 'non-root'
  }
  warnMarkerUnusable(missing ? 'marker missing' : 'marker unreadable')
  return 'unusable'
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

function readPackageTypeMarker(): LinuxPackageType {
  const location = getPackageTypeMarkerLocation()
  if (typeof location === 'string') {
    return location
  }
  try {
    return parsePackageTypeMarker(readFileSync(location.markerPath, 'utf8'))
  } catch (error) {
    return handlePackageTypeMarkerError(error, location.resourcesPath)
  }
}

/** Packaged Linux builds require a valid marker, except legacy AppImages with a missing marker. */
export function getLinuxPackageType(): LinuxPackageType {
  return (cachedPackageType ??= readPackageTypeMarker())
}

export function getLinuxRootPackageType(): LinuxRootPackageType | null {
  const packageType = getLinuxPackageType()
  return packageType === 'deb' || packageType === 'rpm' ? packageType : null
}

// Arch can ship dpkg without dpkg owning Orca; require dpkg's Orca file list as proof.
const DPKG_FILE_LIST = '/var/lib/dpkg/info/orca-ide.list'

/** Repackagers can inherit deb/rpm markers; require the same manager discovery used for installation. */
export function isExternallyManagedLinuxInstall(): boolean {
  if (cachedExternallyManaged === undefined) {
    const packageType = getLinuxRootPackageType()
    cachedExternallyManaged =
      packageType !== null &&
      (!hasTrustedPackageManagerFor(packageType) ||
        (packageType === 'deb' && !existsSync(DPKG_FILE_LIST)))
  }
  return cachedExternallyManaged
}
