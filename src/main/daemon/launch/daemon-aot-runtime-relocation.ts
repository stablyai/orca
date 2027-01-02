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
  hasRecordedAotRuntimeCopy,
  prepareAotRuntimeCopy,
  scheduleAotRuntimeCopy,
  startAotRuntimeCopyCheck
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

/** How long a terminal waits for the copy's check before its daemon runs on Node this time. */
const LAUNCH_CHECK_WAIT_MS = 3_000
/** The relay has no terminal waiting for it. */
const RELAY_CHECK_WAIT_MS = 60_000

/** The installed Windows runtime when a daemon may only run a copy of it. */
function bundledRuntimeToCopy(forkEntryPath: string): string | null {
  const installed =
    process.platform === 'win32' ? resolveDaemonBunAotRuntimePath(forkEntryPath) : null
  return installed &&
    isWindowsBundledInstallTreeAotPath(installed) &&
    !isWindowsBundledInstallTreeAotPath(getDaemonHostRootDir())
    ? installed
    : null
}

/**
 * Detached Windows daemons must never execute directly from inside the NSIS install directory,
 * because installer upgrades sweep/lock that tree and can kill active terminal sessions.
 * They run a verified copy under the profile-scoped local daemon-host root instead. A terminal
 * never waits for that copy to be made: this daemon runs on Node and the next one finds it ready.
 */
export async function resolveAotDaemonExecutablePath(options: {
  forkEntryPath: string
  relocatedAotRuntimePath?: string
}): Promise<string | undefined> {
  if (options.relocatedAotRuntimePath) {
    return options.relocatedAotRuntimePath
  }
  const source = bundledRuntimeToCopy(options.forkEntryPath)
  if (!source) {
    const runtime =
      process.platform === 'win32' ? resolveDaemonBunAotRuntimePath(options.forkEntryPath) : null
    return runtime && !isWindowsBundledInstallTreeAotPath(runtime) ? runtime : undefined
  }
  if (resolveOrcaInternalChildName(options.forkEntryPath) === 'daemon-relay-entry') {
    return (
      (await findVerifiedAotRuntimeCopy(source, RELAY_CHECK_WAIT_MS)) ??
      (await prepareAotRuntimeCopy(source)) ??
      undefined
    )
  }
  const verified = await findVerifiedAotRuntimeCopy(source, LAUNCH_CHECK_WAIT_MS)
  if (!verified) {
    scheduleAotRuntimeCopy(source)
  }
  return verified ?? undefined
}

/** Once no daemon answers, a launch is certain: read the files while it does its other work. */
export function startTerminalDaemonRuntimeCheck(): void {
  const source = bundledRuntimeToCopy('daemon-entry')
  if (source) {
    void startAotRuntimeCopyCheck(source)
  }
}

/** After a daemon is adopted: one from before the switch or the update would otherwise leave the next without a copy. */
export function prepareNextTerminalDaemonRuntime(): void {
  const source = bundledRuntimeToCopy('daemon-entry')
  if (source) {
    scheduleAotRuntimeCopy(source)
  }
}

/** False while the next daemon would run on Node for want of a copy, so replacing one for Bun gains nothing. */
export async function canLaunchTerminalDaemonOnBun(): Promise<boolean> {
  const source = bundledRuntimeToCopy('daemon-entry')
  return !source || (await hasRecordedAotRuntimeCopy(source))
}
