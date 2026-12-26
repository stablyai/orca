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

export function reclaimConsumedSlot<T>(args: {
  legacyKey: string
  revisionKey: string
  sharedKey: string
  seedKey: string
  retiredSeedKey: string
  markerKey: string
  revision: string
  validate: (value: unknown) => value is T
  matches: (value: T) => boolean
  revisionOf: (value: T) => string
}): void {
  const {
    legacyKey,
    revisionKey,
    sharedKey,
    seedKey,
    retiredSeedKey,
    markerKey,
    revision,
    validate,
    matches,
    revisionOf
  } = args
  if (localStorage.getItem(legacyKey) !== null) {
    return
  }
  const seedRaw = localStorage.getItem(seedKey)
  const seed = parseStoredAnnotationRecord(seedRaw, validate)
  const seedMatches = seed !== null && matches(seed) && revisionOf(seed) === revision
  if (
    seedRaw !== null &&
    (localStorage.getItem(revisionKey) !== null ||
      localStorage.getItem(sharedKey) !== null ||
      seedMatches)
  ) {
    // Fence retired v1 seeds so a paused concurrent migrator cannot resurrect them.
    localStorage.setItem(retiredSeedKey, '1')
    localStorage.removeItem(seedKey)
  }
  // Revision keys are immutable per revision, so removal cannot delete a newer write.
  if (localStorage.getItem(seedKey) === null) {
    localStorage.removeItem(revisionKey)
    const shared = parseStoredAnnotationRecord(localStorage.getItem(sharedKey), validate)
    // Shared v2 keys are read-only legacy slots; new writes always target revision keys.
    if (shared !== null && matches(shared) && revisionOf(shared) === revision) {
      localStorage.removeItem(sharedKey)
    }
  }
  const remainingShared = parseStoredAnnotationRecord(localStorage.getItem(sharedKey), validate)
  const remainingSeed = parseStoredAnnotationRecord(localStorage.getItem(seedKey), validate)
  if (
    localStorage.getItem(revisionKey) === null &&
    (remainingShared === null ||
      !matches(remainingShared) ||
      revisionOf(remainingShared) !== revision) &&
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
