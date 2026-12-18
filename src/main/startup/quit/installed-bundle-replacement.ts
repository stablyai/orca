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

type IdentitySample = { status: 'present'; identity: string } | { status: 'missing' | 'unknown' }

// Package managers (Homebrew casks, deb/rpm) can swap the bundle under a running Orca: renderer
// files then come from the new build while this main process still runs the old one. The renderer
// lives in app.asar.unpacked, but those installers replace app.asar with it, so app.asar stands in.
let launchIdentity: Promise<IdentitySample> | undefined

async function readPathIdentity(
  filePath: string,
  stat: typeof lstatBigInt = lstatBigInt
): Promise<IdentitySample> {
  if (!filePath) {
    return { status: 'unknown' }
  }
  try {
    // Why original-fs: patched fs reports app.asar as a directory with a fixed inode.
    const s = await stat(filePath)
    return { status: 'present', identity: `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}` }
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
    return { status: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unknown' }
  }
}

async function readUnpackedPackageVersion(manifestPath: string): Promise<string | null> {
  try {
    const manifest: unknown = JSON.parse(await readUtf8File(manifestPath))
    const version =
      typeof manifest === 'object' && manifest !== null && 'version' in manifest
        ? manifest.version
        : null
    return typeof version === 'string' && version.length > 0 ? version : null
  } catch {
    return null
  }
}

// Short-circuit immediately on any required ENOENT so a hung sibling stat cannot mask missing files.
function statRequiredPaths(
  paths: readonly [string, string, string],
  stat: typeof lstatBigInt
): Promise<IdentitySample | 'missing'> {
  return new Promise((resolve) => {
    let left: number = paths.length
    let asar: IdentitySample = { status: 'unknown' }
    paths.forEach((filePath, i) => {
      void readPathIdentity(filePath, stat).then((sample) => {
        if (left === 0) {
          return
        }
        if (sample.status === 'missing') {
          left = 0
          resolve('missing')
        } else {
          if (i === 0) {
            asar = sample
          }
          if (--left === 0) {
            resolve(asar)
          }
        }
      })
    })
  })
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
  lstat?: typeof lstatBigInt
}): Promise<InstalledBundleRecoveryVerdict> {
  const appPath = app.getAppPath()
  if (!app.isPackaged || !appPath.endsWith('.asar')) {
    return { status: 'ok' }
  }
  const unpackedDir = `${appPath}.unpacked`
  const currentAsar = await statRequiredPaths(
    [
      appPath,
      path.join(unpackedDir, 'out', 'renderer', 'index.html'),
      options?.execPath ?? process.execPath
    ],
    options?.lstat ?? lstatBigInt
  )
  if (currentAsar === 'missing') {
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
  return asarVersion !== null && asarVersion === unpackedVersion && asarVersion !== app.getVersion()
    ? { status: 'stale' }
    : { status: 'ok' }
}
