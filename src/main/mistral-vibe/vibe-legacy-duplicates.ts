import { createHash } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import {
  wslGatedLstat,
  wslGatedReaddir
} from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  VIBE_LEGACY_MESSAGES,
  VIBE_LEGACY_META,
  isVibeLegacyFolderResumable,
  readVibeLegacyMeta,
  vibeLegacyFolderShortId
} from './vibe-legacy-session'
import { readVibeStoreJson } from './vibe-store-json'
import { vibeStoreRevision } from './vibe-store-revision'
import { isVibeObject } from './vibe-wire-values'

async function sameShortIdFolders(directory: string, signal?: AbortSignal): Promise<string[]> {
  const shortId = vibeLegacyFolderShortId(directory)
  const entries = await wslGatedReaddir(dirname(directory), 'scan', signal)
  return entries
    .filter(
      (entry) =>
        entry.isDirectory() &&
        vibeLegacyFolderShortId(entry.name) === shortId &&
        isVibeLegacyFolderResumable(join(dirname(directory), entry.name))
    )
    .map((entry) => entry.name)
    .sort()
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
          isVibeLegacyFolderResumable(join(saveDir, entry.name))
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
const imports = new Map<string, { at: number; ids: Promise<Set<string>> }>()

async function readImportedIds(unified: string, signal?: AbortSignal): Promise<Set<string>> {
  const ids = new Set<string>()
  let names: string[]
  try {
    names = (await wslGatedReaddir(unified, 'scan', signal))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .slice(0, IMPORT_SCAN_LIMIT)
  } catch {
    signal?.throwIfAborted()
    return ids
  }
  for (let start = 0; start < names.length; start += 16) {
    await Promise.all(
      names.slice(start, start + 16).map(async (name) => {
        try {
          const summary = await readVibeStoreJson(
            join(unified, name, 'listing-summary.json'),
            1024 * 1024,
            signal
          )
          const entry = isVibeObject(summary) && isVibeObject(summary.entry) ? summary.entry : {}
          const provenance = isVibeObject(entry.import_provenance) ? entry.import_provenance : {}
          const source = isVibeObject(provenance.source) ? provenance.source : {}
          if (source.backend === 'legacy' && typeof source.session_id === 'string') {
            ids.add(source.session_id)
          }
        } catch {
          signal?.throwIfAborted()
          // Vibe writes this summary lazily; without it the earlier copy stays listed.
        }
      })
    )
  }
  return ids
}

/** Vibe stops listing an earlier-format session once it has copied it into a unified one. */
export async function isVibeLegacySessionImported(
  directory: string,
  sessionId: string,
  signal?: AbortSignal
): Promise<boolean> {
  const unified = join(dirname(directory), 'unified')
  let cached = imports.get(unified)
  if (!cached || Date.now() - cached.at > IMPORT_TTL_MS) {
    cached = { at: Date.now(), ids: readImportedIds(unified, signal) }
    imports.set(unified, cached)
    // A cancelled read must not answer for the next scan.
    cached.ids.catch(() => imports.delete(unified))
  }
  return (await cached.ids).has(sessionId)
}

export function clearVibeLegacyImportCache(): void {
  imports.clear()
}

/** A row also changes when a newer copy or Vibe's own import appears beside it. */
export async function vibeLegacyStoreRevision(metaPath: string, signal?: AbortSignal) {
  const directory = dirname(metaPath)
  const own = await vibeStoreRevision(directory, signal)
  if (!own) {
    return undefined
  }
  const hash = createHash('sha256')
    .update(own.revision)
    .update(String(isVibeLegacyFolderResumable(directory)))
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
        hash.update(JSON.stringify([name, file, stat?.size ?? null, stat?.mtimeMs ?? null]))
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
