// A panel draws a handful of images; the cap bounds the URLs kept for a plugin that cycles through many.
const MAX_CACHED_IMAGES = 64

type Entry = { pending: Promise<string | null>; users: number }

/**
 * Object URLs for one panel session's images, one read per path. Why users are counted: a worker
 * that keeps registering new pictures makes a new `orca-image:` name each time, so past the cap the
 * least recently used URLs go, but never one an `Image` still shows, since revoking it would
 * blank that image. The cap bounds what nothing shows; main bounds the bytes a plugin can show.
 */
export class PluginPanelImageUrlCache {
  // Map order is recency: a load moves the entry to the end.
  private readonly entries = new Map<string, Entry>()

  constructor(
    private readonly read: (path: string) => Promise<string | null>,
    private readonly revoke: (url: string) => void,
    private readonly max = MAX_CACHED_IMAGES
  ) {}

  /** The URL for `path`, or null when it cannot be shown; pair each call with `release`. */
  load(path: string): Promise<string | null> {
    const known = this.entries.get(path)
    if (known) {
      known.users += 1
      this.entries.delete(path)
      this.entries.set(path, known)
      return known.pending
    }
    this.keepAtMost(this.max - 1)
    const pending = this.read(path)
      .catch(() => null)
      .then((url) => {
        // Not kept: an `orca-image:` Orca dropped shows again once the worker registers it.
        if (url === null && this.entries.get(path)?.pending === pending) {
          this.entries.delete(path)
        }
        return url
      })
    this.entries.set(path, { pending, users: 1 })
    return pending
  }

  /** Ends one `load` of `path`; `pending` is what that load returned, so a stale release of a
   *  replaced entry cannot free one still in use. */
  release(path: string, pending: Promise<string | null>): void {
    const entry = this.entries.get(path)
    if (entry?.pending === pending && entry.users > 0) {
      entry.users -= 1
      this.keepAtMost(this.max)
    }
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      this.revokeWhenRead(entry)
    }
    this.entries.clear()
  }

  // Drops the oldest URLs nothing shows; what is shown stays, so a panel of many images may pass the cap.
  private keepAtMost(limit: number): void {
    for (const [path, entry] of this.entries) {
      if (this.entries.size <= limit) {
        return
      }
      if (entry.users === 0) {
        this.entries.delete(path)
        this.revokeWhenRead(entry)
      }
    }
  }

  private revokeWhenRead(entry: Entry): void {
    void entry.pending.then((url) => url && this.revoke(url))
  }
}
