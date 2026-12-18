import { app } from 'electron'
import path from 'node:path'
import { lstatBigInt, readUtf8File } from '../../filesystem/asar-transparent-fs'
import { readAsarPackageVersion } from './asar-package-version'

export type InstalledBundleChange = {
  changed: boolean
  runningVersion: string
  /** Version now installed on disk; null when it cannot be read from the archive. */
  installedVersion: string | null
}

export type InstalledBundleRecoveryVerdict =
  | { status: 'ok' }
  | { status: 'replaced' }
  | { status: 'incomplete'; reason: 'missing-files' | 'version-mismatch' }
  | { status: 'stale' }

type IdentitySample =
  | { status: 'present'; identity: string }
  | { status: 'missing' }
  | { status: 'unknown' }

// Package managers (Homebrew casks, deb/rpm) can swap the bundle under a running Orca: renderer
// files then come from the new build while this main process still runs the old one. The renderer
// lives in app.asar.unpacked, but those installers replace app.asar with it, so app.asar stands in.
let launchIdentity: Promise<IdentitySample> | undefined

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  )
}

async function readPathIdentity(filePath: string): Promise<IdentitySample> {
  if (!filePath) {
    return { status: 'unknown' }
  }
  try {
    // Why original-fs: patched fs reports app.asar as a directory with a fixed inode.
    const stats = await lstatBigInt(filePath)
    return {
      status: 'present',
      identity: `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}`
    }
  } catch (error) {
    return isMissingFileError(error) ? { status: 'missing' } : { status: 'unknown' }
  }
}

async function readUnpackedPackageVersion(manifestPath: string): Promise<string | null> {
  try {
    const manifest: unknown = JSON.parse(await readUtf8File(manifestPath))
    return typeof manifest === 'object' &&
      manifest !== null &&
      'version' in manifest &&
      typeof manifest.version === 'string' &&
      manifest.version.length > 0
      ? manifest.version
      : null
  } catch {
    return null
  }
}

/** Call once at startup, before any renderer can ask; later calls keep the first identity. */
export function recordLaunchBundleIdentity(): void {
  // Dev builds serve the renderer from Vite, so a reload there always matches main.
  if (app.isPackaged) {
    launchIdentity ??= readPathIdentity(app.getAppPath())
  }
}

/** A missing bundle (install still in progress) is not reported: a restart could not relaunch. */
export async function isInstalledBundleReplaced(): Promise<boolean> {
  if (!launchIdentity) {
    return false
  }
  const [atLaunch, current] = await Promise.all([
    launchIdentity,
    readPathIdentity(app.getAppPath())
  ])
  return (
    atLaunch.status === 'present' &&
    current.status === 'present' &&
    current.identity !== atLaunch.identity
  )
}

export async function readInstalledBundleChange(): Promise<InstalledBundleChange> {
  const runningVersion = app.getVersion()
  const changed = await isInstalledBundleReplaced()
  return {
    changed,
    runningVersion,
    installedVersion: changed ? await readAsarPackageVersion(app.getAppPath()) : runningVersion
  }
}

/** Recovery-only disk check for packaged app.asar; zero extra I/O on healthy launches. */
export async function inspectInstalledBundleForRecovery(options?: {
  execPath?: string
}): Promise<InstalledBundleRecoveryVerdict> {
  const appPath = app.getAppPath()
  if (!app.isPackaged || !appPath.endsWith('.asar')) {
    return { status: 'ok' }
  }
  const unpackedDir = `${appPath}.unpacked`
  const [currentAsar, rendererHtml, executable] = await Promise.all([
    readPathIdentity(appPath),
    readPathIdentity(path.join(unpackedDir, 'out', 'renderer', 'index.html')),
    readPathIdentity(options?.execPath ?? process.execPath)
  ])
  // Positive missing evidence returns immediately without waiting on version reads or launch state.
  if (
    currentAsar.status === 'missing' ||
    rendererHtml.status === 'missing' ||
    executable.status === 'missing'
  ) {
    return { status: 'incomplete', reason: 'missing-files' }
  }

  const [atLaunch, asarVersion, unpackedVersion] = await Promise.all([
    launchIdentity ?? Promise.resolve(null),
    readAsarPackageVersion(appPath),
    readUnpackedPackageVersion(path.join(unpackedDir, 'out', 'package.json'))
  ])

  if (asarVersion !== null && unpackedVersion !== null && asarVersion !== unpackedVersion) {
    return { status: 'incomplete', reason: 'version-mismatch' }
  }
  if (
    atLaunch?.status === 'present' &&
    currentAsar.status === 'present' &&
    currentAsar.identity !== atLaunch.identity
  ) {
    return { status: 'replaced' }
  }
  if (
    asarVersion !== null &&
    unpackedVersion !== null &&
    asarVersion === unpackedVersion &&
    asarVersion !== app.getVersion()
  ) {
    return { status: 'stale' }
  }
  return { status: 'ok' }
}
