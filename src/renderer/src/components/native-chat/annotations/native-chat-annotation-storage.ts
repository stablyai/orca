import { readNativeChatAnnotationRecord } from './native-chat-annotation-quarantine'
import {
  parseStoredAnnotationRecord,
  reclaimConsumedAnnotationMarkers,
  reclaimConsumedSlot
} from './native-chat-annotation-reclaim'
import {
  isLegacyAnnotationSnapshot,
  isNativeChatAnnotation,
  isNativeChatAnnotationAnchor,
  isNativeChatAnnotationEditor,
  isValidAnnotationKeyPart,
  nativeChatAnnotationEditorRevision,
  nativeChatAnnotationRevision,
  nativeChatAnnotationStorageError,
  readAnnotationRevisionCandidate,
  selectLatestAnnotationRevision,
  writeRevisionRecord,
  type RevisionCandidate
} from './native-chat-annotation-records'
import type {
  NativeChatAnnotation,
  NativeChatAnnotationEditor,
  NativeChatAnnotationsSnapshot
} from './native-chat-annotations-store'

export {
  isNativeChatAnnotation,
  isNativeChatAnnotationAnchor,
  isNativeChatAnnotationEditor,
  isValidAnnotationKeyPart,
  nativeChatAnnotationEditorRevision,
  nativeChatAnnotationRevision,
  nativeChatAnnotationStorageError
}

export function nativeChatAnnotationStorage(scopeKey: string) {
  const legacyKey = `orca:native-chat-annotations:v1:${scopeKey}`
  const prefix = `orca:native-chat-annotations:v2:${encodeURIComponent(scopeKey)}:`
  const sharedNoteKey = (id: string): string => `${prefix}note:${encodeURIComponent(id)}`
  const noteRevisionKey = (id: string, revision: string): string =>
    `${prefix}note:${encodeURIComponent(id)}:${encodeURIComponent(revision)}`
  const sharedEditorKey = `${prefix}editor`
  const editorRevisionKey = (revision: string): string =>
    `${prefix}editor:${encodeURIComponent(revision)}`
  const legacyNoteKey = (id: string): string => `${prefix}legacy-note:${encodeURIComponent(id)}`
  const legacyEditorKey = `${prefix}legacy-editor`
  const retiredNoteKey = (id: string): string =>
    `${prefix}legacy-retired-note:${encodeURIComponent(id)}`
  const retiredEditorKey = `${prefix}legacy-retired-editor`
  const consumedNoteKey = (note: NativeChatAnnotation): string =>
    `${prefix}consumed-note:${encodeURIComponent(note.id)}:${encodeURIComponent(nativeChatAnnotationRevision(note))}`
  const consumedEditorKey = (editor: NativeChatAnnotationEditor): string =>
    `${prefix}consumed-editor:${encodeURIComponent(nativeChatAnnotationEditorRevision(editor))}`
  let readError: string | undefined
  const readRecord = <T>(key: string, validate: (value: unknown) => value is T): T | undefined =>
    readNativeChatAnnotationRecord(key, `${prefix}quarantine:`, validate, (error) => {
      readError ??= error
        ? nativeChatAnnotationStorageError(error)
        : 'Saved annotations could not be read.'
    })
  const reclaimNote = (id: string, revision: string, markerKey: string): void =>
    reclaimConsumedSlot({
      legacyKey,
      revisionKey: noteRevisionKey(id, revision),
      sharedKey: sharedNoteKey(id),
      seedKey: legacyNoteKey(id),
      retiredSeedKey: retiredNoteKey(id),
      markerKey,
      revision,
      validate: isNativeChatAnnotation,
      matches: (entry) => entry.id === id,
      revisionOf: nativeChatAnnotationRevision
    })
  const reclaimEditor = (revision: string, markerKey: string): void =>
    reclaimConsumedSlot({
      legacyKey,
      revisionKey: editorRevisionKey(revision),
      sharedKey: sharedEditorKey,
      seedKey: legacyEditorKey,
      retiredSeedKey: retiredEditorKey,
      markerKey,
      revision,
      validate: isNativeChatAnnotationEditor,
      matches: () => true,
      revisionOf: nativeChatAnnotationEditorRevision
    })
  const migrate = (): NativeChatAnnotationsSnapshot => {
    const value = readRecord(legacyKey, isLegacyAnnotationSnapshot)
    if (!value) {
      return { notes: [] }
    }
    const legacy: NativeChatAnnotationsSnapshot = {
      notes: value.notes,
      ...('editor' in value && isNativeChatAnnotationEditor(value.editor)
        ? { editor: value.editor }
        : {})
    }
    try {
      for (const note of legacy.notes) {
        if (localStorage.getItem(retiredNoteKey(note.id)) === null) {
          localStorage.setItem(legacyNoteKey(note.id), JSON.stringify(note))
        }
      }
      if (legacy.editor && localStorage.getItem(retiredEditorKey) === null) {
        localStorage.setItem(legacyEditorKey, JSON.stringify(legacy.editor))
      }
      localStorage.removeItem(legacyKey)
      return legacy
    } catch (error) {
      return { ...legacy, persistenceError: nativeChatAnnotationStorageError(error) }
    }
  }
  return {
    matches: (key: string | null): boolean =>
      key === null || key === legacyKey || key.startsWith(prefix),
    read: (retry = false): NativeChatAnnotationsSnapshot => {
      if (retry) {
        readError = undefined
      }
      const legacy = migrate()
      const keys = Array.from({ length: localStorage.length }, (_, index) =>
        localStorage.key(index)
      )
      const legacyGone = localStorage.getItem(legacyKey) === null
      const inherited = new Map<string, NativeChatAnnotation>()
      for (const note of legacy.notes) {
        if (localStorage.getItem(retiredNoteKey(note.id)) === null) {
          inherited.set(note.id, note)
        }
      }
      const noteCandidates = new Map<string, RevisionCandidate<NativeChatAnnotation>[]>()
      const editorCandidates: RevisionCandidate<NativeChatAnnotationEditor>[] = []
      for (const key of keys) {
        if (!key) {
          continue
        }
        if (key.startsWith(`${prefix}legacy-note:`)) {
          const note = readRecord(
            key,
            (value): value is NativeChatAnnotation =>
              isNativeChatAnnotation(value) && key === legacyNoteKey(value.id)
          )
          if (!note) {
            continue
          }
          if (localStorage.getItem(retiredNoteKey(note.id)) !== null) {
            if (legacyGone) {
              localStorage.removeItem(key)
            }
          } else {
            inherited.set(note.id, note)
          }
        } else if (key.startsWith(`${prefix}note:`)) {
          const revisionScoped = key.slice(`${prefix}note:`.length).includes(':')
          const candidate = readAnnotationRevisionCandidate({
            key,
            revisionScoped,
            validate: isNativeChatAnnotation,
            matchesKey: (note) =>
              key ===
              (revisionScoped
                ? noteRevisionKey(note.id, nativeChatAnnotationRevision(note))
                : sharedNoteKey(note.id)),
            revisionOf: nativeChatAnnotationRevision,
            readRecord
          })
          if (candidate) {
            const list = noteCandidates.get(candidate.record.id) ?? []
            list.push(candidate)
            noteCandidates.set(candidate.record.id, list)
          }
        } else if (key === sharedEditorKey || key.startsWith(`${prefix}editor:`)) {
          const revisionScoped = key !== sharedEditorKey
          const candidate = readAnnotationRevisionCandidate({
            key,
            revisionScoped,
            validate: isNativeChatAnnotationEditor,
            matchesKey: (editor) =>
              !revisionScoped ||
              key === editorRevisionKey(nativeChatAnnotationEditorRevision(editor)),
            revisionOf: nativeChatAnnotationEditorRevision,
            readRecord
          })
          if (candidate) {
            editorCandidates.push(candidate)
          }
        }
      }
      const notes: NativeChatAnnotation[] = []
      for (const [id, candidates] of noteCandidates) {
        inherited.delete(id)
        const winner = selectLatestAnnotationRevision(
          candidates,
          (note) => localStorage.getItem(consumedNoteKey(note)) !== null
        )
        if (winner) {
          notes.push(winner)
        }
      }
      for (const note of inherited.values()) {
        if (localStorage.getItem(consumedNoteKey(note)) === null) {
          notes.push(note)
        }
      }
      notes.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      let editor: NativeChatAnnotationEditor | undefined
      if (editorCandidates.length > 0) {
        editor = selectLatestAnnotationRevision(
          editorCandidates,
          (entry) => localStorage.getItem(consumedEditorKey(entry)) !== null
        )
      } else if (localStorage.getItem(retiredEditorKey) !== null) {
        if (legacyGone) {
          localStorage.removeItem(legacyEditorKey)
        }
      } else {
        const legacyEditor =
          readRecord(legacyEditorKey, isNativeChatAnnotationEditor) ?? legacy.editor
        if (
          legacyEditor !== undefined &&
          localStorage.getItem(consumedEditorKey(legacyEditor)) === null
        ) {
          editor = legacyEditor
        }
      }
      reclaimConsumedAnnotationMarkers(keys, legacyKey, prefix, reclaimNote, reclaimEditor)
      return {
        notes,
        ...(legacy.persistenceError || readError
          ? { persistenceError: legacy.persistenceError ?? readError }
          : {}),
        ...(editor !== undefined ? { editor } : {})
      }
    },
    writeNote: (note: NativeChatAnnotation, supersedes?: string): void =>
      writeRevisionRecord({
        record: note,
        revision: nativeChatAnnotationRevision(note),
        revisionKey: (rev) => noteRevisionKey(note.id, rev),
        sharedKey: sharedNoteKey(note.id),
        legacyKey,
        seedKey: legacyNoteKey(note.id),
        retiredSeedKey: retiredNoteKey(note.id),
        supersedes,
        validate: isNativeChatAnnotation,
        matches: (entry) => entry.id === note.id,
        revisionOf: nativeChatAnnotationRevision,
        parseStored: parseStoredAnnotationRecord
      }),
    consumeNote: (note: NativeChatAnnotation): void => {
      const markerKey = consumedNoteKey(note)
      localStorage.setItem(markerKey, '1')
      reclaimNote(note.id, nativeChatAnnotationRevision(note), markerKey)
    },
    consumeEditor: (editor: NativeChatAnnotationEditor): void => {
      const markerKey = consumedEditorKey(editor)
      localStorage.setItem(markerKey, '1')
      reclaimEditor(nativeChatAnnotationEditorRevision(editor), markerKey)
    },
    writeEditor: (editor: NativeChatAnnotationEditor, supersedes?: string): void =>
      writeRevisionRecord({
        record: editor,
        revision: nativeChatAnnotationEditorRevision(editor),
        revisionKey: editorRevisionKey,
        sharedKey: sharedEditorKey,
        legacyKey,
        seedKey: legacyEditorKey,
        retiredSeedKey: retiredEditorKey,
        supersedes,
        validate: isNativeChatAnnotationEditor,
        matches: () => true,
        revisionOf: nativeChatAnnotationEditorRevision,
        parseStored: parseStoredAnnotationRecord
      })
  }
}
