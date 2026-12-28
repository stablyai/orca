import type { Dirent } from 'node:fs'
import { readdir, readFile, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { compareAppVersions, isValidAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { normalizeTagToVersion } from '#shared/updater/release-channel'
import {
  releaseAssetPolicyChannelForAppVersion,
  type ReleaseAssetPolicyChannel
} from '../remote-policies/release-asset-policy-live-update'
import { bunAotRuntimeInstallPath } from './bun-aot-runtime-download'

function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error: unknown) {
    // EPERM means the process exists under another user/permission boundary.
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'EPERM'
  }
}

/**
 * Finds `runtime/bun-aot/<version>` directories still pinned by a live detached terminal or
 * provider-relay daemon so pruning never unlinks `process.execPath` out from under it.
 * Fails closed (`unsafeToPrune: true`) if a pid-record swap/hold is mid-flight or unreadable.
 */
export async function findLiveDaemonPinnedBunAotVersions(
  userDataPath: string,
  isPidAlive: (pid: number) => boolean = defaultIsPidAlive
): Promise<{ pinned: Set<string>; livePids: number[]; unsafeToPrune: boolean }> {
  const pinned = new Set<string>()
  const livePids: number[] = []
  let unsafeToPrune = false
  const daemonDirs = [join(userDataPath, 'daemon'), join(userDataPath, 'daemon', 'relay')]

  await Promise.all(
    daemonDirs.map(async (dir) => {
      let files: string[]
      try {
        files = await readdir(dir)
      } catch {
        return
      }
      if (files.some((name) => name.includes('.swap-') || name.includes('.hold-'))) {
        unsafeToPrune = true
      }
      await Promise.all(
        files
          .filter((name) => name.endsWith('.pid'))
          .map(async (name) => {
            let parsed: unknown
            try {
              parsed = JSON.parse(await readFile(join(dir, name), 'utf8'))
            } catch {
              unsafeToPrune = true
              return
            }
            if (typeof parsed !== 'object' || parsed === null) {
              unsafeToPrune = true
              return
            }
            const pid = 'pid' in parsed && typeof parsed.pid === 'number' ? parsed.pid : null
            if (pid === null || pid <= 0 || !isPidAlive(pid)) {
              return
            }
            livePids.push(pid)
            if ('appVersion' in parsed && typeof parsed.appVersion === 'string') {
              pinned.add(normalizeTagToVersion(parsed.appVersion))
            }
          })
      )
    })
  )
  return { pinned, livePids, unsafeToPrune }
}

/**
 * Keeps disk usage bounded to the active version, at most one newest pre-staged update, and any
 * version pinned by a live detached terminal/relay daemon; reclaims the rest (or the whole
 * directory when opted out and no live daemon pins a version).
 */
export async function pruneBunAotRuntimes(options: {
  userDataPath: string
  keepVersions: ReadonlySet<string>
  keepNewerThanVersion?: string
  pruneTempFiles?: boolean
  /** Windows: older apps left an unsigned copy beside the CLI marker, which is still needed. */
  pruneDownloadedBinary?: boolean
  /** When set (policy pause rather than explicit user opt-out), only prune entries in this channel. */
  pruneChannel?: ReleaseAssetPolicyChannel
  isPidAlive?: (pid: number) => boolean
}): Promise<void> {
  const rootDir = join(options.userDataPath, 'runtime', 'bun-aot')
  const { pinned, unsafeToPrune } = await findLiveDaemonPinnedBunAotVersions(
    options.userDataPath,
    options.isPidAlive
  )
  if (unsafeToPrune) {
    return
  }
  const keepSet = new Set<string>([...options.keepVersions, ...pinned])
  const keepNewerThan = options.keepNewerThanVersion

  if (keepSet.size === 0 && !keepNewerThan && !options.pruneChannel) {
    await rm(rootDir, { recursive: true, force: true }).catch(() => {})
    return
  }
  let entries: Dirent[]
  try {
    entries = await readdir(rootDir, { withFileTypes: true })
  } catch {
    return
  }

  // Keep only the single newest pre-staged update so repeated hourly pre-stages never accumulate.
  let newestStaged: string | null = null
  if (keepNewerThan) {
    for (const entry of entries) {
      if (
        isValidAppVersion(entry.name) &&
        (!options.pruneChannel ||
          releaseAssetPolicyChannelForAppVersion(entry.name) === options.pruneChannel) &&
        compareAppVersions(entry.name, keepNewerThan) > 0 &&
        (!newestStaged || compareAppVersions(entry.name, newestStaged) > 0)
      ) {
        newestStaged = entry.name
      }
    }
    if (newestStaged) {
      keepSet.add(newestStaged)
    }
  }

  await Promise.all(
    entries.map(async (entry) => {
      if (
        options.pruneChannel &&
        (!entry.isDirectory() ||
          releaseAssetPolicyChannelForAppVersion(entry.name) !== options.pruneChannel)
      ) {
        return
      }
      const entryPath = join(rootDir, entry.name)
      if (!keepSet.has(entry.name)) {
        // Ignore EBUSY/EPERM on Windows if an older helper is still exiting; next boot removes it.
        await rm(entryPath, { recursive: true, force: true }).catch(() => {})
        return
      }
      if (options.pruneDownloadedBinary && entry.isDirectory()) {
        await rm(bunAotRuntimeInstallPath(options.userDataPath, entry.name), {
          force: true
        }).catch(() => {})
      }
      if (options.pruneTempFiles && entry.isDirectory()) {
        const inner = await readdir(entryPath).catch((): string[] => [])
        await Promise.all(
          inner
            .filter((name) => name.endsWith('.download.tmp'))
            .map((name) => rm(join(entryPath, name), { force: true }).catch(() => {}))
        )
      }
    })
  )

  if (options.pruneChannel && keepSet.size === 0 && !keepNewerThan) {
    // Launchers probe whenever the root exists. Leave concurrent writes and other channels intact.
    await rmdir(rootDir).catch(() => {})
  }
}
