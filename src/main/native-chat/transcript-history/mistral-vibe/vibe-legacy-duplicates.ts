// COMPAT(vibe-session-logs): Vibe keeps the original log after importing it under a new session ID.
import { createHash } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import {
  wslGatedLstat,
  wslGatedReaddir,
  wslGatedStat
} from '../../transcript-filesystem/wsl-transcript-fs-access'
import {
  VIBE_LEGACY_MESSAGES,
  VIBE_LEGACY_META,
  vibeLegacyFolderPrefix,
  readVibeLegacyMeta,
  vibeLegacyFolderShortId
} from './vibe-legacy-session'
import { createVibeSharedRead } from './vibe-shared-read'
import { readVibeStoreJson } from './vibe-store-json'
import { isVibeSourceFileError } from './vibe-stored-session-error'
import { vibeStoreRevision } from './vibe-store-revision'
import { isVibeObject } from './vibe-wire-values'

type SiblingIndex = {
  stamp: string
  // Coarse directory timestamps cannot show a folder added in the same tick as the listing.
  expiresAt: number
  names: Map<string, string[]>
}

const SIBLING_RACY_MS = 2_000

async function saveDirStamp(saveDir: string, signal?: AbortSignal) {
  // The listing follows a linked save_dir, so its stamp must follow it too.
  const stat = await wslGatedStat(saveDir, 'scan', signal)
  return { stamp: [stat.dev, stat.ino, stat.mtimeMs, stat.ctimeMs].join(':'), stat }
}

// One listing per save_dir serves every row of a scan; a row costs one lstat to confirm it.
const siblingIndexes = createVibeSharedRead<SiblingIndex>({
  read: async (saveDir, signal) => {
    // Stamp before listing, so a change during the listing invalidates it.
    const { stamp, stat } = await saveDirStamp(saveDir, signal)
    const listedAt = Date.now()
    const names = new Map<string, string[]>()
    for (const entry of await wslGatedReaddir(saveDir, 'scan', signal)) {
      const prefix = vibeLegacyFolderPrefix(entry.name)
      const shortId = vibeLegacyFolderShortId(entry.name)
      if (entry.isDirectory() && prefix !== undefined && shortId !== null) {
        const key = JSON.stringify([prefix, shortId])
        names.set(key, [...(names.get(key) ?? []), entry.name])
      }
    }
    for (const group of names.values()) {
      group.sort()
    }
    const racy =
      // A WSL mount's directory times are not relied on to show every change.
      isWslUncPath(saveDir) || listedAt - Math.max(stat.mtimeMs, stat.ctimeMs) < SIBLING_RACY_MS
    return {
      value: {
        stamp,
        expiresAt: racy ? listedAt + SIBLING_RACY_MS : Number.POSITIVE_INFINITY,
        names
      },
      cacheable: true
    }
  },
  isFresh: async (saveDir, index, _at, signal) =>
    Date.now() < index.expiresAt && (await saveDirStamp(saveDir, signal)).stamp === index.stamp
})

async function sameShortIdFolders(directory: string, signal?: AbortSignal): Promise<string[]> {
  const index = await siblingIndexes.get(dirname(directory), signal)
  return (
    index.names.get(
      JSON.stringify([vibeLegacyFolderPrefix(directory), vibeLegacyFolderShortId(directory)])
    ) ?? []
  )
}

async function messagesMtime(directory: string, signal?: AbortSignal): Promise<number | null> {
  try {
    const stat = await wslGatedLstat(join(directory, VIBE_LEGACY_MESSAGES), 'scan', signal)
    return stat.isFile() ? stat.mtimeMs : null
  } catch {
    signal?.throwIfAborted()
    return null
  }
}

/** Vibe resumes the copy whose log changed last when one ID has several folders. */
export async function hasNewerVibeLegacyCopy(
  directory: string,
  sessionId: string,
  signal?: AbortSignal
): Promise<boolean> {
  const own = basename(directory)
  const ownMtime = (await messagesMtime(directory, signal)) ?? 0
  for (const name of await sameShortIdFolders(directory, signal)) {
    if (name === own) {
      continue
    }
    const sibling = join(dirname(directory), name)
    const mtime = await messagesMtime(sibling, signal)
    if (mtime === null || mtime < ownMtime || (mtime === ownMtime && name < own)) {
      continue
    }
    try {
      if ((await readVibeLegacyMeta(sibling, signal)).sessionId === sessionId) {
        return true
      }
    } catch {
      signal?.throwIfAborted()
      // An unreadable sibling cannot be resumed, so it does not replace this copy.
    }
  }
  return false
}

/** The copy of `sessionId` Vibe would resume from this save_dir, as its `meta.json` path. */
export async function findVibeLegacyTranscript(
  saveDir: string,
  prefix: string,
  sessionId: string,
  signal?: AbortSignal
): Promise<string | null> {
  let names: string[]
  try {
    names = (await wslGatedReaddir(saveDir, 'scan', signal))
      .filter(
        (entry) =>
          entry.isDirectory() &&
          vibeLegacyFolderShortId(entry.name) === sessionId.slice(0, 8) &&
          vibeLegacyFolderPrefix(entry.name) === prefix
      )
      .map((entry) => entry.name)
  } catch {
    signal?.throwIfAborted()
    return null
  }
  let found: { name: string; mtime: number } | null = null
  for (const name of names) {
    const directory = join(saveDir, name)
    const mtime = await messagesMtime(directory, signal)
    if (
      mtime === null ||
      (found && (mtime < found.mtime || (mtime === found.mtime && name < found.name)))
    ) {
      continue
    }
    try {
      if ((await readVibeLegacyMeta(directory, signal)).sessionId === sessionId) {
        found = { name, mtime }
      }
    } catch {
      signal?.throwIfAborted()
    }
  }
  return found ? join(saveDir, found.name, VIBE_LEGACY_META) : null
}

const IMPORT_TTL_MS = 30_000
const IMPORT_SCAN_LIMIT = 20_000

// Absent, or a record Vibe itself could not use: an answer, unlike a read that was refused.
const isSettledMiss = (error: unknown): boolean =>
  error instanceof SyntaxError ||
  (isVibeSourceFileError(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR'))

type ImportedIds = { ids: Set<string>; scannedAt: number }
type PartialImportScan = { scannedAt: number; found: Map<string, string | null>; failed: string[] }

// Summaries a scan could not read, with the answers it did get; the next read retries only those.
const partialScans = new Map<string, PartialImportScan>()

async function readImportSource(unified: string, name: string, signal: AbortSignal) {
  const summary = await readVibeStoreJson(
    join(unified, name, 'listing-summary.json'),
    1024 * 1024,
    signal
  )
  const entry = isVibeObject(summary) && isVibeObject(summary.entry) ? summary.entry : {}
  const provenance = isVibeObject(entry.import_provenance) ? entry.import_provenance : {}
  const source = isVibeObject(provenance.source) ? provenance.source : {}
  return source.backend === 'legacy' && typeof source.session_id === 'string'
    ? source.session_id
    : null
}

async function readImportedIds(
  unified: string,
  signal: AbortSignal
): Promise<{ value: ImportedIds; cacheable: boolean }> {
  const previous = partialScans.get(unified)
  const retry = previous && Date.now() - previous.scannedAt <= IMPORT_TTL_MS ? previous : undefined
  const scannedAt = retry?.scannedAt ?? Date.now()
  const found = new Map(retry?.found)
  let names = retry?.failed
  if (!names) {
    try {
      names = (await wslGatedReaddir(unified, 'scan', signal))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .slice(0, IMPORT_SCAN_LIMIT)
    } catch (error) {
      signal.throwIfAborted()
      return { value: { ids: new Set(), scannedAt }, cacheable: isSettledMiss(error) }
    }
  }
  const failed: string[] = []
  for (let start = 0; start < names.length; start += 16) {
    await Promise.all(
      names.slice(start, start + 16).map(async (name) => {
        try {
          found.set(name, await readImportSource(unified, name, signal))
        } catch (error) {
          signal.throwIfAborted()
          // Vibe writes this summary lazily; without it the earlier copy stays listed.
          if (isSettledMiss(error)) {
            found.set(name, null)
          } else {
            failed.push(name)
          }
        }
      })
    )
  }
  if (partialScans.get(unified) === previous) {
    if (failed.length > 0) {
      partialScans.set(unified, { scannedAt, found, failed })
    } else {
      partialScans.delete(unified)
    }
  }
  const ids = new Set([...found.values()].filter((id) => id !== null))
  // A refused summary is never a cached answer: the next lookup rereads just the refused ones.
  return { value: { ids, scannedAt }, cacheable: failed.length === 0 }
}

const imports = createVibeSharedRead<ImportedIds>({
  read: readImportedIds,
  isFresh: (_unified, { scannedAt }) => Date.now() - scannedAt <= IMPORT_TTL_MS
})

/** Vibe stops listing an earlier-format session once it has copied it into a unified one. */
export async function isVibeLegacySessionImported(
  directory: string,
  sessionId: string,
  signal?: AbortSignal
): Promise<boolean> {
  return (await imports.get(join(dirname(directory), 'unified'), signal)).ids.has(sessionId)
}

export function clearVibeLegacyImportCache(): void {
  imports.clear()
  partialScans.clear()
  siblingIndexes.clear()
}

/** A row also changes when a newer copy or Vibe's own import appears beside it. */
export async function vibeLegacyStoreRevision(metaPath: string, signal?: AbortSignal) {
  const directory = dirname(metaPath)
  const own = await vibeStoreRevision(directory, signal)
  if (!own) {
    return undefined
  }
  const hash = createHash('sha256').update(own.revision)
  try {
    for (const name of await sameShortIdFolders(directory, signal)) {
      if (name === basename(directory)) {
        continue
      }
      for (const file of [VIBE_LEGACY_META, VIBE_LEGACY_MESSAGES]) {
        const stat = await wslGatedLstat(
          join(dirname(directory), name, file),
          'scan',
          signal
        ).catch(() => null)
        hash.update(
          JSON.stringify([
            name,
            file,
            // Identity and change time: a replaced file can keep its size and mtime.
            ...(stat ? [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs] : [null])
          ])
        )
      }
    }
    const meta = await readVibeLegacyMeta(directory, signal).catch(() => null)
    if (meta && (await isVibeLegacySessionImported(directory, meta.sessionId, signal))) {
      hash.update('imported')
    }
  } catch {
    signal?.throwIfAborted()
  }
  return { ...own, revision: hash.digest('hex') }
}
