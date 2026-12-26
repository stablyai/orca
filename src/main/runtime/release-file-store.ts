/** Keeps one release file per app version in userData, downloaded in the background and checked before use. */
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { isPrereleaseAppVersion } from '../../shared/app-lifecycle/identity/app-version'
import { normalizeTagToVersion } from '../../shared/updater/release-channel'
import { releaseAssetUrl } from './bun-aot-runtime-download'
import {
  throwIfUnwanted,
  withDownloadedDaemonJit,
  type PackedDownloadLimits
} from './daemon-jit-download'

const RETRY_AFTER_MS = 10 * 60_000

export type DownloadedReleaseFile = {
  /** Becomes the version's folder once `describe` returns. */
  staging: string
  /** Deleted after `describe`. */
  unpackedPath: string
  unpackedSha256: string
  appVersion: string
  signal: AbortSignal
}

export type ReleaseFileStore = {
  versionDir: () => string
  remove: () => Promise<void>
  removeAll: () => Promise<void>
  /** One download at a time, and none for a while after a failure. Null means none is due: only full releases carry the file. */
  download: () => Promise<{ downloadedBytes: number }> | null
}

export function createReleaseFileStore(options: {
  dirName: string
  asset: string
  /** Names a variable that replaces the release URL in tests. */
  urlEnv: string
  limits: PackedDownloadLimits
  isWanted: () => boolean
  /** Keeps the packed download in the version's folder under this name. */
  packedName?: string
  describe: (file: DownloadedReleaseFile) => Promise<void>
}): ReleaseFileStore {
  const { isWanted, packedName } = options
  const root = (): string => join(getAppEnvironment().getPath('userData'), options.dirName)
  const versionDir = (): string =>
    join(root(), normalizeTagToVersion(getAppEnvironment().getVersion()))
  const urlOverride = (): string | undefined => process.env[options.urlEnv]?.trim()
  const remove = (): Promise<void> => rm(versionDir(), { recursive: true, force: true })
  let running: Promise<{ downloadedBytes: number }> | null = null
  let retryAt = 0

  const install = async (): Promise<{ downloadedBytes: number }> => {
    const environment = getAppEnvironment()
    const appVersion = normalizeTagToVersion(environment.getVersion())
    const staging = join(root(), `.staging-${randomUUID()}`)
    const stop = new AbortController()
    environment.onWillQuit(() => stop.abort())
    // Another running instance may be downloading here, so only finished older versions and day-old leftovers go.
    await removeOldEntries(root(), appVersion)
    await mkdir(staging, { recursive: true, mode: 0o700 })
    try {
      return await withDownloadedDaemonJit(
        {
          url: urlOverride() || releaseAssetUrl(appVersion, options.asset),
          signal: stop.signal,
          isWanted,
          limits: options.limits,
          ...(packedName ? { keepPackedAt: join(staging, packedName) } : {})
        },
        join(staging, 'download'),
        async (unpackedPath, signal, unpackedSha256) => {
          await options.describe({ staging, unpackedPath, unpackedSha256, appVersion, signal })
          throwIfUnwanted({ isWanted }, signal)
          await rm(unpackedPath, { force: true })
          await remove()
          await rename(staging, join(root(), appVersion))
        }
      )
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => {})
    }
  }

  return {
    versionDir,
    remove,
    removeAll: () => rm(root(), { recursive: true, force: true }),
    download: () => {
      if (
        (!running && Date.now() < retryAt) ||
        (!urlOverride() && isPrereleaseAppVersion(getAppEnvironment().getVersion()))
      ) {
        return null
      }
      running ??= install()
        .catch((error: unknown) => {
          retryAt = Date.now() + RETRY_AFTER_MS
          throw error
        })
        .finally(() => {
          running = null
        })
      return running
    }
  }
}

async function removeOldEntries(root: string, appVersion: string): Promise<void> {
  const dayAgo = Date.now() - 24 * 60 * 60_000
  for (const name of await readdir(root).catch((): string[] => [])) {
    const path = join(root, name)
    const isLeftover =
      !name.startsWith('.staging-') ||
      (await stat(path).then(
        ({ mtimeMs }) => mtimeMs < dayAgo,
        () => false
      ))
    if (name !== appVersion && isLeftover) {
      await rm(path, { recursive: true, force: true }).catch(() => {})
    }
  }
}
