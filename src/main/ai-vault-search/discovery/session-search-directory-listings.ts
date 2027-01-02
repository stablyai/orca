import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { errorMessage } from '#shared/errors/error-message'
import {
  wslGatedLstat,
  wslGatedReaddir
} from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'

type SessionSearchDirectoryListing =
  | { listed: true; names: ReadonlySet<string> }
  | { listed: false; missing: boolean; message: string }

/** Whether one exact spelling resolves; null when the lookup failed for another reason. */
type SessionSearchEntryLookup = { found: boolean } | { found: null; message: string }

export type SessionSearchDirectoryReader = {
  namesIn(directory: string, signal?: AbortSignal): Promise<SessionSearchDirectoryListing>
  /** Re-read a seeded directory via the base reader before proving absence; undefined if live. */
  refreshNamesIn?(
    directory: string,
    signal?: AbortSignal
  ): Promise<SessionSearchDirectoryListing | undefined>
  /** Listed spellings equal to `name` ignoring case; empty until namesIn has listed `directory`. */
  caseVariantsIn(directory: string, name: string): readonly string[]
  entryExists(path: string, signal?: AbortSignal): Promise<SessionSearchEntryLookup>
}

/** Reuse per-pass directory verdicts so retirement rows share consistent evidence. */
export class SessionSearchDirectoryListings implements SessionSearchDirectoryReader {
  private readonly listings = new Map<string, SessionSearchDirectoryListing>()
  // Folded once per directory so case-variant checks stay O(1) per row.
  private readonly foldedNames = new Map<string, ReadonlyMap<string, readonly string[]>>()

  async namesIn(directory: string, signal?: AbortSignal): Promise<SessionSearchDirectoryListing> {
    const cached = this.listings.get(directory)
    if (cached) {
      return cached
    }
    const listing = await readDirectory(directory, signal)
    this.listings.set(directory, listing)
    return listing
  }

  caseVariantsIn(directory: string, name: string): readonly string[] {
    const listing = this.listings.get(directory)
    if (!listing?.listed) {
      return []
    }
    let folded = this.foldedNames.get(directory)
    if (!folded) {
      folded = Map.groupBy(listing.names, (entry) => entry.toLowerCase())
      this.foldedNames.set(directory, folded)
    }
    return folded.get(name.toLowerCase()) ?? []
  }

  async entryExists(path: string, signal?: AbortSignal): Promise<SessionSearchEntryLookup> {
    try {
      await wslGatedLstat(path, 'scan', signal)
      return { found: true }
    } catch (error) {
      return isDefinitiveAbsence(error)
        ? { found: false }
        : { found: null, message: errorMessage(error) }
    }
  }

  get size(): number {
    return this.listings.size
  }
}

/** Reuse directory listings already verified during this pass before issuing another readdir. */
export function withVerifiedDirectoryListings(
  base: SessionSearchDirectoryReader,
  verifiedNames: (directory: string) => ReadonlySet<string> | undefined
): SessionSearchDirectoryReader {
  const seeded = new Map<string, ReadonlySet<string>>()
  const refreshed = new Set<string>()
  return {
    namesIn(directory, signal) {
      if (!refreshed.has(directory)) {
        const names = seeded.get(directory) ?? verifiedNames(directory)
        if (names) {
          seeded.set(directory, names)
          return Promise.resolve({ listed: true, names })
        }
      }
      return base.namesIn(directory, signal)
    },
    refreshNamesIn(directory, signal) {
      if (seeded.delete(directory)) {
        refreshed.add(directory)
        return base.namesIn(directory, signal)
      }
      return base.refreshNamesIn?.(directory, signal) ?? Promise.resolve(undefined)
    },
    caseVariantsIn(directory, name) {
      const names = seeded.get(directory)
      if (!names) {
        return base.caseVariantsIn(directory, name)
      }
      const lower = name.toLowerCase()
      return [...names].filter((entry) => entry.toLowerCase() === lower)
    },
    entryExists: (path, signal) => base.entryExists(path, signal)
  }
}

async function readDirectory(
  directory: string,
  signal?: AbortSignal
): Promise<SessionSearchDirectoryListing> {
  try {
    const entries = await wslGatedReaddir(directory, 'scan', signal)
    return { listed: true, names: new Set(entries.map((entry) => entry.name)) }
  } catch (error) {
    return {
      listed: false,
      missing: isDefinitiveAbsence(error),
      message: errorMessage(error)
    }
  }
}
