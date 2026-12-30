import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  resolveDaemonJitRuntimePath,
  resolveDesktopBunAotRuntimePath,
  resolveStagedHelperBunAotRuntimePath
} from '#shared/runtime/desktop-bun-aot-runtime'
import { resolveOrcaInternalChildName } from '#shared/runtime/orcad-internal-child'
import { getDaemonHostRootDir } from '../executable-host/windows/daemon-host-relocation'

let cachedBundledHash: { path: string; size: number; mtimeMs: number; sha256: string } | null = null

export function isPathInsideDirCaseInsensitive(rootDir: string, candidatePath: string): boolean {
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

function hashFileSha256(filePath: string): Promise<string> {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', rejectHash)
    stream.on('end', () => resolveHash(hash.digest('hex')))
  })
}

async function resolveBundledSourceSha256(
  filePath: string,
  size: number,
  mtimeMs: number
): Promise<string> {
  if (
    cachedBundledHash &&
    cachedBundledHash.path === filePath &&
    cachedBundledHash.size === size &&
    cachedBundledHash.mtimeMs === mtimeMs
  ) {
    return cachedBundledHash.sha256
  }
  const sha256 = await hashFileSha256(filePath)
  cachedBundledHash = { path: filePath, size, mtimeMs, sha256 }
  return sha256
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
  if (
    process.platform === 'darwin' &&
    process.env.ORCA_MAC_TERMINAL_PREVIEW === '1' &&
    process.env.ORCA_DISABLE_BUN_AOT_RUNTIME !== '1' &&
    getAppEnvironment().isPackaged() &&
    process.resourcesPath &&
    resolveOrcaInternalChildName(forkEntryPath) === 'daemon-entry'
  ) {
    return join(process.resourcesPath, 'runtime', 'bun-aot', 'orca-runtime')
  }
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
 * Copy the bundled binary into an immutable content-addressed path under the profile-scoped
 * local daemon-host root (`getDaemonHostRootDir()`), outside roaming AppData and the install tree.
 */
export async function resolveAotDaemonExecutablePath(options: {
  forkEntryPath: string
  userDataPath: string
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
  try {
    const sourceStat = await stat(desktopAotRuntime)
    const sourceSha256 = await resolveBundledSourceSha256(
      desktopAotRuntime,
      sourceStat.size,
      sourceStat.mtimeMs
    )
    const targetPath = join(
      getDaemonHostRootDir(),
      getAppEnvironment().getVersion(),
      'bun-aot',
      `orca-runtime-${sourceSha256.slice(0, 16)}.exe`
    )
    if (isWindowsBundledInstallTreeAotPath(targetPath)) {
      return undefined
    }
    const existingStat = await stat(targetPath).catch(() => null)
    if (
      existingStat &&
      existingStat.size === sourceStat.size &&
      (await hashFileSha256(targetPath).catch(() => null)) === sourceSha256
    ) {
      return targetPath
    }
    await mkdir(dirname(targetPath), { recursive: true })
    const tmpPath = `${targetPath}.relocate.${String(process.pid)}.${randomUUID().slice(0, 8)}.tmp`
    try {
      await copyFile(desktopAotRuntime, tmpPath)
      // Re-hash the staged copy so a concurrent install update can never publish mismatched bytes.
      if ((await hashFileSha256(tmpPath)) !== sourceSha256) {
        await rm(tmpPath, { force: true }).catch(() => {})
        return undefined
      }
      await rename(tmpPath, targetPath)
      return targetPath
    } catch {
      await rm(tmpPath, { force: true }).catch(() => {})
      const racedSha = await hashFileSha256(targetPath).catch(() => null)
      return racedSha === sourceSha256 ? targetPath : undefined
    }
  } catch {
    return undefined
  }
}
