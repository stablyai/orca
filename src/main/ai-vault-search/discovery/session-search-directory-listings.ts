import { dirname, join } from 'node:path'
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
  /** Listed spellings equal to `name` ignoring case; empty until namesIn has listed `directory`. */
  caseVariantsIn(directory: string, name: string): readonly string[]
  entryExists(path: string, signal?: AbortSignal): Promise<SessionSearchEntryLookup>
  recordListed?(directory: string, entries: readonly { name: string }[]): void
}

type DirectoryListingSlot = SessionSearchDirectoryListing | readonly { name: string }[]

/** Reuse per-pass directory verdicts so retirement rows share consistent evidence. */
export class SessionSearchDirectoryListings implements SessionSearchDirectoryReader {
  private readonly listings = new Map<string, DirectoryListingSlot>()
  // Folded once per directory so case-variant checks stay O(1) per row.
  private readonly foldedNames = new Map<string, ReadonlyMap<string, readonly string[]>>()

  recordListed(directory: string, entries: readonly { name: string }[]): void {
    directory = directoryKey(directory)
    this.listings.set(directory, entries)
    this.foldedNames.delete(directory)
  }

  async namesIn(directory: string, signal?: AbortSignal): Promise<SessionSearchDirectoryListing> {
    directory = directoryKey(directory)
    const cached = this.listings.get(directory)
    if (cached && 'listed' in cached) {
      return cached
    }
    const listing: SessionSearchDirectoryListing = cached
      ? { listed: true, names: new Set(cached.map((entry) => entry.name)) }
      : await readDirectory(directory, signal)
    this.listings.set(directory, listing)
    return listing
  }

  caseVariantsIn(directory: string, name: string): readonly string[] {
    directory = directoryKey(directory)
    const listing = this.listings.get(directory)
    if (!listing || !('listed' in listing) || !listing.listed) {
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

function directoryKey(path: string): string {
  return path.length > 1 && /[\\/]$/.test(path) ? dirname(join(path, '-')) : path
}
