/** Downloads whose check ran out of time, kept packed and unchecked for the next app start. */
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { compareAppVersions, isValidAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { BunAotDownloadError } from './bun-aot-runtime-stream'

/** App starts that may check one version before a computer counts as too slow for it. */
export const MAX_UNFINISHED_CHECKS = 3
/** As long as a finished helper of an update nobody installs. */
const UNUSED_NEXT_VERSION_MS = 14 * 24 * 60 * 60 * 1000

export function isUnfinishedCheck(error: unknown): boolean {
  return (
    error instanceof BunAotDownloadError &&
    (error.code === 'signature_timeout' || error.code === 'self_check_timeout')
  )
}

export type KeptDownload = { packedPath: string; checksumPath: string; checksPath: string }

export function keptDownloadIn(folder: string, version: string): KeptDownload {
  const packedPath = join(folder, `${version}.zst`)
  return {
    packedPath,
    checksumPath: `${packedPath}.sha256`,
    checksPath: join(folder, `${version}.checks`)
  }
}

/** Moves a kept download to `path`; null when there is none. The caller compares the checksums again. */
export async function takeKeptDownload(kept: KeptDownload, path: string): Promise<string | null> {
  try {
    const checksums = await readFile(kept.checksumPath, 'utf8')
    await rename(kept.packedPath, path)
    return checksums
  } catch {
    return null
  }
}

/** The packed file comes last, so one without its checksums is never found. */
export async function keepDownload(
  kept: KeptDownload,
  path: string,
  checksums: string
): Promise<void> {
  await mkdir(dirname(kept.packedPath), { recursive: true, mode: 0o700 })
  await writeFile(kept.checksumPath, checksums, { mode: 0o600 })
  await rename(path, kept.packedPath)
}

/** How many checks of this version ran out of time, this one included. */
export async function countUnfinishedCheck({ checksPath }: KeptDownload): Promise<number> {
  const earlier = Number.parseInt(await readFile(checksPath, 'utf8').catch(() => '0'), 10)
  const count = (Number.isInteger(earlier) ? earlier : 0) + 1
  await mkdir(dirname(checksPath), { recursive: true, mode: 0o700 })
  await writeFile(checksPath, String(count), { mode: 0o600 })
  return count
}

export async function forgetKeptDownload(kept: KeptDownload): Promise<void> {
  await Promise.all(Object.values(kept).map((path) => rm(path, { force: true })))
}

/** Keeps the running version's download and the newest one fetched ahead of an update. */
export async function removeStaleKeptDownloads(
  folder: string,
  current: string,
  isWanted: (version: string) => boolean
): Promise<void> {
  const names = await readdir(folder).catch((): string[] => [])
  const versions = [
    ...new Set(names.map((name) => name.replace(/\.(?:zst|zst\.sha256|checks)$/, '')))
  ]
  const isFresh = async (version: string): Promise<boolean> => {
    // Any of its files: a download being kept right now has no count yet.
    const times = await Promise.all(
      Object.values(keptDownloadIn(folder, version)).map((path) =>
        stat(path).then(
          ({ mtimeMs }) => mtimeMs,
          () => 0
        )
      )
    )
    return Date.now() - Math.max(...times) < UNUSED_NEXT_VERSION_MS
  }
  let next: string | null = null
  for (const version of versions) {
    if (
      isValidAppVersion(version) &&
      compareAppVersions(version, next ?? current) > 0 &&
      (await isFresh(version))
    ) {
      next = version
    }
  }
  for (const version of versions) {
    if ((version !== current && version !== next) || !isWanted(version)) {
      await forgetKeptDownload(keptDownloadIn(folder, version))
    }
  }
}
