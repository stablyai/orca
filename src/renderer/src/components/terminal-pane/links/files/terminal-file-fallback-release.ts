// The exact releases the file click fallback settled: it opened their file, or their press already
// went to the terminal app. Other handlers can preventDefault a release for their own reasons
// (Linux paste opt-out marks every middle-button mouseup), so link activations check this mark.
const fileFallbackReleases = new WeakSet<Event>()

export function markFileFallbackRelease(event: Event): void {
  fileFallbackReleases.add(event)
}

export function isFileFallbackRelease(event: Event | undefined): boolean {
  return event !== undefined && fileFallbackReleases.has(event)
}
