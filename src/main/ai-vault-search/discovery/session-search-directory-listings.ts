import { sharedPromiseSettlementWaiters } from '../../../shared/concurrency/promise-settlement-waiters'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  wslGatedLstat,
  wslGatedReaddir
} from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'

export type SessionSearchDirectoryListing =
  | { listed: true; names: ReadonlySet<string> }
  | { listed: false; missing: boolean; message: string }

/** Whether one exact spelling resolves; null when the lookup failed for another reason. */
export type SessionSearchEntryLookup = { found: boolean } | { found: null; message: string }

export type SessionSearchDirectoryReader = {
  namesIn(directory: string, signal?: AbortSignal): Promise<SessionSearchDirectoryListing>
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

// A folder on a mount that stopped answering (a linked NAS share) would otherwise hold the pass;
// an unanswered listing keeps its rows like any other failed one.
const DIRECTORY_LISTING_TIMEOUT_MS = 5_000

async function readDirectory(
  directory: string,
  signal?: AbortSignal
): Promise<SessionSearchDirectoryListing> {
  try {
    const entries = await sharedPromiseSettlementWaiters(
      wslGatedReaddir(directory, 'scan', signal)
    ).wait({
      signal,
      timeoutMs: DIRECTORY_LISTING_TIMEOUT_MS,
      createTimeoutError: () =>
        new Error(`${directory} did not respond within ${DIRECTORY_LISTING_TIMEOUT_MS / 1000}s`)
    })
    return { listed: true, names: new Set(entries.map((entry) => entry.name)) }
  } catch (error) {
    return {
      listed: false,
      missing: isDefinitiveAbsence(error),
      message: errorMessage(error)
    }
  }
}
