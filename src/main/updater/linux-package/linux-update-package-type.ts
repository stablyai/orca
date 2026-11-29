import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { hasTrustedPackageManagerFor } from './linux-package-install-command'
import type {
  ExternallyManagedReason,
  LinuxRootPackageType
} from '../../../shared/updater/update-status-types'

export type LinuxPackageType = LinuxRootPackageType | 'non-root' | 'unusable'

let cachedPackageType: LinuxPackageType | undefined
let cachedExternallyManagedReason: ExternallyManagedReason | null | undefined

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

/**
 * The mounted (or extract-and-run) image electron-updater can replace, in electron-builder's
 * layout: the binary and resources/ sit directly in $APPDIR, and $APPIMAGE names a file outside
 * it. Rejects a broad ancestor $APPDIR and a directory-like $APPIMAGE (the install tree itself or
 * a parent of it), which an extracted install's wrapper can set. Lexical only: it cannot prove
 * the file is writable or that a symlinked path is the same file.
 */
export function isReplaceableAppImageRuntimeIdentity(identity: {
  appImagePath: unknown
  appDirPath: unknown
  execPath: unknown
  resourcesPath: unknown
}): boolean {
  const { appImagePath, appDirPath, execPath, resourcesPath } = identity
  if (
    !isAbsolutePathString(appImagePath) ||
    !isAbsolutePathString(appDirPath) ||
    !isAbsolutePathString(execPath) ||
    !isAbsolutePathString(resourcesPath) ||
    // A trailing separator or final "." / ".." segment names a directory, never the image file.
    ['', '.', '..'].includes(appImagePath.split(path.sep).at(-1) ?? '')
  ) {
    return false
  }
  const appDir = path.resolve(appDirPath)
  const image = path.resolve(appImagePath)
  return (
    path.dirname(path.resolve(execPath)) === appDir &&
    path.resolve(resourcesPath) === path.join(appDir, 'resources') &&
    image !== appDir &&
    !isInsideDirectory(appDir, image) &&
    !isInsideDirectory(image, appDir)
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

function readPackageTypeMarker(): LinuxPackageType {
  if (process.platform !== 'linux' || !app.isPackaged) {
    return 'non-root'
  }
  const resourcesPath = process.resourcesPath
  if (typeof resourcesPath !== 'string' || resourcesPath.length === 0) {
    warnMarkerUnusable('resourcesPath unavailable')
    return 'unusable'
  }
  let raw: string
  try {
    raw = readFileSync(path.join(resourcesPath, 'package-type'), 'utf8')
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException)?.code === 'ENOENT' &&
      hasLegacyAppImageRuntimeIdentity(resourcesPath)
    ) {
      return 'non-root'
    }
    warnMarkerUnusable(
      (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'marker missing' : 'marker unreadable'
    )
    return 'unusable'
  }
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

/**
 * Whether this AppImage-marked copy lacks a file electron-updater can replace. The updater stays
 * inactive without $APPIMAGE (its checks resolve with no result), and its install refuses anything
 * but an absolute, NUL-free path. Repackagers that ship the extracted tree (e.g. an AUR package)
 * keep the marker but never set it; an $APPIMAGE inherited from another launch names a mount this
 * process does not run from (isReplaceableAppImageRuntimeIdentity has the accepted layout). A
 * file deleted after launch is not probed: the AppImage runtime sets $APPIMAGE to the running
 * image, and a later removal fails through the install error path.
 * Pure: callers pass the cached package type, so this adds no file reads.
 */
export function isAppImageWithoutUpdateTarget(packageType: LinuxPackageType): boolean {
  return (
    packageType === 'non-root' &&
    process.platform === 'linux' &&
    app.isPackaged &&
    !isReplaceableAppImageRuntimeIdentity({
      appImagePath: process.env.APPIMAGE,
      appDirPath: process.env.APPDIR,
      execPath: process.execPath,
      resourcesPath: process.resourcesPath
    })
  )
}

/**
 * Why Orca cannot install updates over this copy, or null when it can. Repackagers can inherit
 * deb/rpm markers; require the same manager discovery used for installation.
 */
export function getExternallyManagedLinuxInstallReason(): ExternallyManagedReason | null {
  if (cachedExternallyManagedReason === undefined) {
    const packageType = getLinuxPackageType()
    if (packageType === 'deb' || packageType === 'rpm') {
      const managed =
        !hasTrustedPackageManagerFor(packageType) ||
        // Why: Arch ships dpkg, and a pacman package built from our .deb keeps the deb marker.
        // `dpkg -i` there unpacks over pacman's files before its dependency check fails.
        (packageType === 'deb' && !existsSync(DPKG_FILE_LIST))
      cachedExternallyManagedReason = managed ? 'package-manager' : null
    } else {
      cachedExternallyManagedReason = isAppImageWithoutUpdateTarget(packageType)
        ? 'appimage-not-replaceable'
        : null
    }
  }
  return cachedExternallyManagedReason
}
