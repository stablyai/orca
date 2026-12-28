// Monotonic so concurrent copies never hit an ABA race and an older copy stays cancelled after a newer attempt.
let clipboardRevision = 0

export function clipboardWriteRevision(): number {
  return clipboardRevision
}

export function notePreloadClipboardWrite(): void {
  clipboardRevision++
}

export function trackClipboardWrite<T>(write: Promise<T>): Promise<T> {
  notePreloadClipboardWrite()
  return write
}
