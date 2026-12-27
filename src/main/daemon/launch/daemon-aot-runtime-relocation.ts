import { dirname, isAbsolute, relative, resolve } from 'node:path'
import process from 'node:process'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  resolveDaemonJitRuntimePath,
  resolveDesktopBunAotRuntimePath,
  resolveStagedHelperBunAotRuntimePath
} from '#shared/runtime/desktop-bun-aot-runtime'
import { resolveOrcaInternalChildName } from '#shared/runtime/orcad-internal-child'
import {
  findVerifiedAotRuntimeCopy,
  prepareAotRuntimeCopy,
  scheduleAotRuntimeCopy
} from './daemon-aot-runtime-copy'
import { getDaemonHostRootDir } from '../executable-host/windows/daemon-host-relocation'

function isPathInsideDirCaseInsensitive(rootDir: string, candidatePath: string): boolean {
  const rel = relative(resolve(rootDir).toLowerCase(), resolve(candidatePath).toLowerCase())
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../') && !isAbsolute(rel))
  )
}

export function isWindowsBundledInstallTreeAotPath(
  aotPath: string,
  platform: NodeJS.Platform = process.platform,
  resourcesPath: string | undefined = process.resourcesPath
): boolean {
  if (platform !== 'win32' || !resourcesPath) {
    return false
  }
  return (
    isPathInsideDirCaseInsensitive(resourcesPath, aotPath) ||
    isPathInsideDirCaseInsensitive(dirname(process.execPath), aotPath)
  )
}

/** Makes the heap collect sooner; the daemon entry removes it before any terminal starts. */
export const MAC_BUN_DAEMON_MEMORY_ENV = { BUN_OPTIONS: '--smol' } as const

/** The daemon-only runtime holds only `daemon-entry`, so the provider relay never uses it. */
export function resolveTerminalDaemonJitRuntimePath(forkEntryPath: string): string | null {
  // Packaged Macs run it only as a checked copy under launchd; this fork is their last resort.
  if (process.platform === 'darwin' && getAppEnvironment().isPackaged()) {
    return null
  }
  return resolveOrcaInternalChildName(forkEntryPath) === 'daemon-entry'
    ? resolveDaemonJitRuntimePath()
    : null
}

/** The provider relay shares this launcher; off macOS only the terminal daemon has its own switch. */
export function resolveDaemonBunAotRuntimePath(forkEntryPath: string): string | null {
  const jitRuntime = resolveTerminalDaemonJitRuntimePath(forkEntryPath)
  if (jitRuntime) {
    return jitRuntime
  }
  if (process.platform === 'darwin') {
    return resolveStagedHelperBunAotRuntimePath('macos-daemon')
  }
  const shared = resolveDesktopBunAotRuntimePath()
  if (!shared || resolveOrcaInternalChildName(forkEntryPath) === 'daemon-relay-entry') {
    return shared
  }
  return resolveStagedHelperBunAotRuntimePath('terminal-daemon')
}

/**
 * Detached Windows daemons must never execute directly from inside the NSIS install directory,
 * because installer upgrades sweep/lock that tree and can kill active terminal sessions.
 * They run a verified copy under the profile-scoped local daemon-host root instead. A terminal
 * never waits for that copy: without one this daemon runs on Node and the next one finds it ready.
 */
export async function resolveAotDaemonExecutablePath(options: {
  forkEntryPath: string
  relocatedAotRuntimePath?: string
}): Promise<string | undefined> {
  if (options.relocatedAotRuntimePath) {
    return options.relocatedAotRuntimePath
  }
  const desktopAotRuntime = resolveDaemonBunAotRuntimePath(options.forkEntryPath)
  if (!desktopAotRuntime || process.platform !== 'win32') {
    return undefined
  }
  if (!isWindowsBundledInstallTreeAotPath(desktopAotRuntime)) {
    return desktopAotRuntime
  }
  if (isWindowsBundledInstallTreeAotPath(getDaemonHostRootDir())) {
    return undefined
  }
  const verified = await findVerifiedAotRuntimeCopy(desktopAotRuntime)
  if (verified) {
    return verified
  }
  if (resolveOrcaInternalChildName(options.forkEntryPath) === 'daemon-relay-entry') {
    return (await prepareAotRuntimeCopy(desktopAotRuntime)) ?? undefined
  }
  scheduleAotRuntimeCopy(desktopAotRuntime)
  return undefined
}

/** After a daemon is adopted: one from before the switch or the update would otherwise leave the next without a copy. */
export async function prepareNextTerminalDaemonRuntime(): Promise<void> {
  if (process.platform === 'win32') {
    await resolveAotDaemonExecutablePath({ forkEntryPath: 'daemon-entry' })
  }
}
