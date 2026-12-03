// Tiles an upload keeps to itself until its whole selection lands: not in the draft yet, still owed a
// slot. Overlapping picks count each other's, so two picks cannot both take the last free slots.
const inFlightImages = new Map<string, number>()

export function countNativeChatDraftImagesInFlight(scope: string | null): number {
  return scope ? (inFlightImages.get(scope) ?? 0) : 0
}

/** Returns the release, which must run exactly once for every tile counted. */
export function reserveNativeChatDraftImagesInFlight(scope: string, count: number): () => void {
  inFlightImages.set(scope, countNativeChatDraftImagesInFlight(scope) + count)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const next = countNativeChatDraftImagesInFlight(scope) - count
    if (next > 0) {
      inFlightImages.set(scope, next)
    } else {
      inFlightImages.delete(scope)
    }
  }
}
