import type {
  NativeChatAnnotation,
  NativeChatAnnotationAnchor,
  NativeChatAnnotationEditor,
  NativeChatAnnotationsSnapshot
} from './native-chat-annotations-store'

export type StoredRevision<T> = {
  record: T
  savedAt: number
  supersedes?: string
}

export type RevisionCandidate<T> = {
  key: string
  record: T
  revision: string
  savedAt: number
  supersedes?: string
  revisionScoped: boolean
}

let lastSavedAt = 0
export function nextAnnotationSavedAt(): number {
  lastSavedAt = Math.max(Date.now(), lastSavedAt + 1)
  return lastSavedAt
}

export function nativeChatAnnotationStorageError(error: unknown): string {
  return error instanceof Error ? error.message : 'Annotations could not be saved.'
}

export function isValidAnnotationKeyPart(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) {
    return false
  }
  try {
    encodeURIComponent(value)
    return true
  } catch {
    return false
  }
}

function hasValidRevision(value: object): boolean {
  return !('revision' in value) || isValidAnnotationKeyPart(value.revision)
}

export function nativeChatAnnotationRevision(note: NativeChatAnnotation): string {
  return (
    note.revision ??
    JSON.stringify([
      note.id,
      note.createdAt,
      note.messageId,
      note.startOffset,
      note.quote,
      note.comment,
      ...(note.endOffset !== undefined ? [note.endOffset] : [])
    ])
  )
}

export function nativeChatAnnotationEditorRevision(editor: NativeChatAnnotationEditor): string {
  return (
    editor.revision ??
    JSON.stringify([
      editor.id,
      editor.anchor.messageId,
      editor.anchor.startOffset,
      editor.anchor.quote,
      editor.comment,
      ...(editor.anchor.endOffset !== undefined ? [editor.anchor.endOffset] : [])
    ])
  )
}

export function isNativeChatAnnotationAnchor(value: unknown): value is NativeChatAnnotationAnchor {
  return (
    typeof value === 'object' &&
    value !== null &&
    'quote' in value &&
    typeof value.quote === 'string' &&
    value.quote.trim().length > 0 &&
    'messageId' in value &&
    typeof value.messageId === 'string' &&
    value.messageId.length > 0 &&
    'startOffset' in value &&
    typeof value.startOffset === 'number' &&
    Number.isSafeInteger(value.startOffset) &&
    value.startOffset >= 0 &&
    (!('detailsIndex' in value) ||
      value.detailsIndex === undefined ||
      (typeof value.detailsIndex === 'number' &&
        Number.isSafeInteger(value.detailsIndex) &&
        value.detailsIndex >= 0)) &&
    (!('endOffset' in value) ||
      value.endOffset === undefined ||
      (typeof value.endOffset === 'number' &&
        Number.isSafeInteger(value.endOffset) &&
        value.endOffset > value.startOffset))
  )
}

export function isNativeChatAnnotation(value: unknown): value is NativeChatAnnotation {
  return (
    isNativeChatAnnotationAnchor(value) &&
    'id' in value &&
    isValidAnnotationKeyPart(value.id) &&
    'comment' in value &&
    typeof value.comment === 'string' &&
    value.comment.trim().length > 0 &&
    'createdAt' in value &&
    typeof value.createdAt === 'number' &&
    Number.isFinite(value.createdAt) &&
    hasValidRevision(value)
  )
}

export function isNativeChatAnnotationEditor(value: unknown): value is NativeChatAnnotationEditor {
  return (
    typeof value === 'object' &&
    value !== null &&
    'anchor' in value &&
    isNativeChatAnnotationAnchor(value.anchor) &&
    'comment' in value &&
    typeof value.comment === 'string' &&
    hasValidRevision(value) &&
    (!('id' in value) || value.id === undefined || isValidAnnotationKeyPart(value.id))
  )
}

export function isLegacyAnnotationSnapshot(
  value: unknown
): value is NativeChatAnnotationsSnapshot & { version: 1 } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'version' in value &&
    value.version === 1 &&
    'notes' in value &&
    Array.isArray(value.notes) &&
    value.notes.every(isNativeChatAnnotation) &&
    new Set(value.notes.map((note) => note.id)).size === value.notes.length &&
    (!('editor' in value) ||
      value.editor === undefined ||
      isNativeChatAnnotationEditor(value.editor))
  )
}

export function isStoredAnnotationRevision<T>(
  value: unknown,
  validate: (entry: unknown) => entry is T
): value is StoredRevision<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'record' in value &&
    validate(value.record) &&
    'savedAt' in value &&
    typeof value.savedAt === 'number' &&
    Number.isFinite(value.savedAt) &&
    (!('supersedes' in value) ||
      value.supersedes === undefined ||
      isValidAnnotationKeyPart(value.supersedes))
  )
}

export function unwrapStoredAnnotationRevision<T>(
  value: T | StoredRevision<T>,
  validate: (entry: unknown) => entry is T
): StoredRevision<T> {
  return isStoredAnnotationRevision(value, validate) ? value : { record: value, savedAt: 0 }
}

export function selectLatestAnnotationRevision<T>(
  candidates: readonly RevisionCandidate<T>[],
  isConsumed: (record: T) => boolean
): T | undefined {
  const superseded = new Set<string>()
  for (const candidate of candidates) {
    if (candidate.supersedes) {
      superseded.add(candidate.supersedes)
    }
  }
  let winner: RevisionCandidate<T> | undefined
  for (const candidate of candidates) {
    if (superseded.has(candidate.revision)) {
      continue
    }
    if (
      !winner ||
      Number(candidate.revisionScoped) > Number(winner.revisionScoped) ||
      (candidate.revisionScoped === winner.revisionScoped &&
        (candidate.savedAt > winner.savedAt ||
          (candidate.savedAt === winner.savedAt && candidate.revision > winner.revision)))
    ) {
      winner = candidate
    }
  }
  // Remove only revisions in this read. A later concurrent edit has its own immutable key.
  if (!winner) {
    return undefined
  }
  for (const candidate of candidates) {
    if (candidate !== winner && candidate.revisionScoped) {
      localStorage.removeItem(candidate.key)
    }
  }
  return isConsumed(winner.record) ? undefined : winner.record
}

export function writeRevisionRecord<T>(args: {
  record: T
  revision: string
  revisionKey: (revision: string) => string
  sharedKey: string
  legacyKey: string
  seedKey: string
  retiredSeedKey: string
  supersedes?: string
  validate: (value: unknown) => value is T
  matches: (value: T) => boolean
  revisionOf: (value: T) => string
  parseStored: <U>(raw: string | null, check: (value: unknown) => value is U) => U | null
}): void {
  const {
    record,
    revision,
    revisionKey,
    sharedKey,
    legacyKey,
    seedKey,
    retiredSeedKey,
    supersedes,
    validate,
    matches,
    revisionOf,
    parseStored
  } = args
  const payload: StoredRevision<T> = {
    record,
    savedAt: nextAnnotationSavedAt(),
    ...(supersedes && supersedes !== revision ? { supersedes } : {})
  }
  localStorage.setItem(revisionKey(revision), JSON.stringify(payload))
  if (localStorage.getItem(legacyKey) !== null || localStorage.getItem(seedKey) !== null) {
    localStorage.setItem(retiredSeedKey, '1')
    if (localStorage.getItem(legacyKey) === null) {
      localStorage.removeItem(seedKey)
    }
  }
  if (supersedes && supersedes !== revision) {
    localStorage.removeItem(revisionKey(supersedes))
    const shared = parseStored(localStorage.getItem(sharedKey), validate)
    if (shared && matches(shared) && revisionOf(shared) === supersedes) {
      localStorage.removeItem(sharedKey)
    }
  }
}

export function readAnnotationRevisionCandidate<T>(args: {
  key: string
  revisionScoped: boolean
  validate: (value: unknown) => value is T
  matchesKey: (record: T) => boolean
  revisionOf: (record: T) => string
  readRecord: <U>(key: string, check: (value: unknown) => value is U) => U | undefined
}): RevisionCandidate<T> | null {
  const { key, revisionScoped, validate, matchesKey, revisionOf, readRecord } = args
  const entry = readRecord(key, (value): value is T | StoredRevision<T> => {
    const candidate = revisionScoped
      ? isStoredAnnotationRevision(value, validate)
        ? value.record
        : validate(value)
          ? value
          : null
      : validate(value)
        ? value
        : null
    return candidate !== null && matchesKey(candidate)
  })
  if (!entry) {
    return null
  }
  const { record, savedAt, supersedes } = unwrapStoredAnnotationRevision(entry, validate)
  return { key, record, revision: revisionOf(record), savedAt, supersedes, revisionScoped }
}
