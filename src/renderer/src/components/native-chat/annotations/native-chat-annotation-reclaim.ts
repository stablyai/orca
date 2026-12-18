export function parseStoredAnnotationRecord<T>(
  raw: string | null,
  validate: (value: unknown) => value is T
): T | null {
  if (raw === null) {
    return null
  }
  try {
    const value: unknown = JSON.parse(raw)
    return validate(value) ? value : null
  } catch {
    return null
  }
}

function removeIfUnchanged(key: string, expected: string): void {
  if (localStorage.getItem(key) === expected) {
    localStorage.removeItem(key)
  }
}

export function reclaimConsumedSlot<T>(args: {
  legacyKey: string
  liveKey: string
  seedKey: string
  markerKey: string
  revision: string
  validate: (value: unknown) => value is T
  matches: (value: T) => boolean
  revisionOf: (value: T) => string
}): void {
  const { legacyKey, liveKey, seedKey, markerKey, revision, validate, matches, revisionOf } = args
  if (localStorage.getItem(legacyKey) !== null) {
    return
  }
  const seedRaw = localStorage.getItem(seedKey)
  const seed = parseStoredAnnotationRecord(seedRaw, validate)
  if (
    seedRaw !== null &&
    (localStorage.getItem(liveKey) !== null ||
      (seed !== null && matches(seed) && revisionOf(seed) === revision))
  ) {
    removeIfUnchanged(seedKey, seedRaw)
  }
  const liveRaw = localStorage.getItem(liveKey)
  const live = parseStoredAnnotationRecord(liveRaw, validate)
  if (
    liveRaw !== null &&
    live !== null &&
    matches(live) &&
    revisionOf(live) === revision &&
    localStorage.getItem(seedKey) === null
  ) {
    removeIfUnchanged(liveKey, liveRaw)
  }
  const remainingLive = parseStoredAnnotationRecord(localStorage.getItem(liveKey), validate)
  const remainingSeed = parseStoredAnnotationRecord(localStorage.getItem(seedKey), validate)
  if (
    (remainingLive === null || !matches(remainingLive) || revisionOf(remainingLive) !== revision) &&
    (remainingSeed === null || !matches(remainingSeed) || revisionOf(remainingSeed) !== revision)
  ) {
    localStorage.removeItem(markerKey)
  }
}

export function reclaimConsumedAnnotationMarkers(
  keys: readonly (string | null)[],
  legacyKey: string,
  prefix: string,
  onNoteMarker: (id: string, revision: string, markerKey: string) => void,
  onEditorMarker: (revision: string, markerKey: string) => void
): void {
  if (localStorage.getItem(legacyKey) !== null) {
    return
  }
  const noteMarkerPrefix = `${prefix}consumed-note:`
  const editorMarkerPrefix = `${prefix}consumed-editor:`
  for (const key of keys) {
    if (!key) {
      continue
    }
    if (key.startsWith(noteMarkerPrefix)) {
      const rest = key.slice(noteMarkerPrefix.length)
      const split = rest.indexOf(':')
      if (split <= 0) {
        continue
      }
      try {
        onNoteMarker(
          decodeURIComponent(rest.slice(0, split)),
          decodeURIComponent(rest.slice(split + 1)),
          key
        )
      } catch {
        // Leave unreadable marker keys untouched.
      }
    } else if (key.startsWith(editorMarkerPrefix)) {
      try {
        onEditorMarker(decodeURIComponent(key.slice(editorMarkerPrefix.length)), key)
      } catch {
        // Leave unreadable marker keys untouched.
      }
    }
  }
}
