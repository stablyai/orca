import { readdir, stat } from 'node:fs/promises'

// A listing is reused only while the folder still has the change stamp read with it, and that
// stamp was at least this long before the read: any later change lands on a later stamp, even on
// filesystems that keep 2 s timestamps (git's racy-clean rule).
const SETTLED_MS = 2000

type Stamp = { key: string; changedMs: number }
type Listing = { key: string; readAt: number; names: ReadonlySet<string> }

async function changeStamp(folder: string): Promise<Stamp | null> {
  const stats = await stat(folder, { bigint: true }).catch(() => null)
  if (!stats) {
    return null
  }
  // Adding, removing or renaming an entry moves the folder's mtime; ctime in the key also catches
  // a change made after the read that leaves mtime alone.
  return {
    key: `${stats.dev}:${stats.ino}:${stats.mtimeNs}:${stats.ctimeNs}`,
    changedMs: Number(stats.mtimeNs / 1_000_000n)
  }
}

/** Folded entry names of the folders one sweep re-checks; created per sweep, so nothing outlives it. */
export class FolderSiblingNames {
  private readonly listings = new Map<string, Listing>()

  constructor(private readonly fold: (name: string) => string) {}

  /** Whether the folder holds an entry that folds to `wanted`; true when it can't be listed. */
  async holds(folder: string, wanted: string): Promise<boolean> {
    const before = await changeStamp(folder)
    const kept = this.listings.get(folder)
    if (before && kept?.key === before.key && kept.readAt - before.changedMs >= SETTLED_MS) {
      return kept.names.has(wanted)
    }
    const readAt = Date.now()
    const entries = await readdir(folder).catch(() => null)
    if (entries === null) {
      this.listings.delete(folder)
      return true
    }
    const names = new Set(entries.map((entry) => this.fold(entry.trim())))
    // A folder that changed while it was listed is answered from this read but never kept.
    const after = await changeStamp(folder)
    if (before && after?.key === before.key) {
      this.listings.set(folder, { key: before.key, readAt, names })
    } else {
      this.listings.delete(folder)
    }
    return names.has(wanted)
  }
}
