import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app } from 'electron'
import { readAsarPackageVersion } from '../../filesystem/asar-package-version'
import { lstatBigInt } from '../../filesystem/asar-transparent-fs'

export type InstalledBundleChange = {
  changed: boolean
  runningVersion: string
  /** Version now installed on disk; null when it cannot be read from the archive. */
  installedVersion: string | null
}

// Package managers (Homebrew casks, deb/rpm) can swap the bundle under a running Orca: renderer
// files then come from the new build while this main process still runs the old one. The renderer
// lives in app.asar.unpacked, but those installers replace app.asar with it, so app.asar stands in.
let launchIdentity: Promise<string | null> | undefined

async function readBundleIdentity(): Promise<string | null> {
  try {
    // Why original-fs: patched fs reports app.asar as a directory with a fixed inode.
    const stats = await lstatBigInt(app.getAppPath())
    return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}`
  } catch {
    return null
  }
}

/** Call once at startup, before any renderer can ask; later calls keep the first identity. */
export function recordLaunchBundleIdentity(): void {
  // Dev builds serve the renderer from Vite, so a reload there always matches main.
  if (app.isPackaged) {
    launchIdentity ??= readBundleIdentity()
  }
}

export type InstalledBundleState = 'unchanged' | 'replaced' | 'missing'

/** Reports whether the installed app.asar changed or vanished since launch. */
export async function readInstalledBundleState(): Promise<InstalledBundleState> {
  if (!launchIdentity) {
    return 'unchanged'
  }
  const [atLaunch, current] = await Promise.all([launchIdentity, readBundleIdentity()])
  if (current === null) {
    return 'missing'
  }
  if (atLaunch === null) {
    return 'unchanged'
  }
  return current !== atLaunch ? 'replaced' : 'unchanged'
}

/** A missing bundle (install still in progress) is not reported: a restart could not relaunch. */
export async function isInstalledBundleReplaced(): Promise<boolean> {
  return (await readInstalledBundleState()) === 'replaced'
}

const BUNDLE_SETTLE_POLL_MS = 500

/** Null while an installer has app.asar or the framework every child process loads off disk. */
async function readMacBundleFiles(): Promise<string | null> {
  const framework = 'Electron Framework'
  try {
    const [identity, binary] = await Promise.all([
      readBundleIdentity(),
      stat(join(process.resourcesPath, '..', 'Frameworks', `${framework}.framework`, framework))
    ])
    return identity && `${identity}|${binary.ino}:${binary.size}:${binary.mtimeMs}`
  } catch {
    return null
  }
}

/** True while a Mac bundle is part-way through a swap: dyld aborts every child started from it. */
export async function isInstalledBundleIncomplete(): Promise<boolean> {
  return process.platform === 'darwin' && app.isPackaged && (await readMacBundleFiles()) === null
}

/** True once two polls in a row see the same complete bundle; false at the deadline. */
export async function waitForInstalledBundle(timeoutMs: number): Promise<boolean> {
  const deadline = performance.now() + timeoutMs
  let previous: string | null = null
  while (performance.now() < deadline) {
    const current = await readMacBundleFiles()
    if (current !== null && current === previous) {
      return true
    }
    previous = current
    await delay(BUNDLE_SETTLE_POLL_MS)
  }
  return false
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
