import { useCallback, useMemo, useRef, useState } from 'react'
import {
  groupNativeChatNotesByFrame,
  NATIVE_CHAT_NOTE_MAX_FRAMES,
  nativeChatSameNoteFrame,
  renumberNativeChatNotes,
  type NativeChatMediaNote,
  type NativeChatNoteMark
} from './native-chat-media-notes'

/** What the panel's prompt asks about: an unadded note, or an unsaved change to one. */
export type NativeChatNotesConfirm = { reason: 'close' | 'done' | 'replace' | 'cancel' | 'clear' }

export type NativeChatNotesStatus =
  | { kind: 'removed' }
  | { kind: 'frame-limit' }
  /** `discard`: Close's way out when the notes can't go to the message box (closes without them);
   *  `copy` takes their text to the clipboard first, so Discard need not lose them. */
  | { kind: 'error'; message: string; discard?: () => void; copy?: () => void }

/** Undo steps kept per viewer. */
const HISTORY_MAX = 50
type NotesSnapshot = { notes: NativeChatMediaNote[]; imageSrc?: string }

let noteSequence = 0
const nextNoteId = (): string => `note-${Date.now().toString(36)}-${(noteSequence += 1)}`

/** The notes being made on one media item: placing, editing, removing (with Undo), and the unadded-note guard. */
export function useNativeChatNotesEditor(initial: {
  notes?: readonly NativeChatMediaNote[]
  /** Marks already drawn into the image; new numbers continue after them. */
  offset?: number
  imageSrc?: string
}) {
  const offset = initial.offset ?? 0
  const [notes, setNotes] = useState<NativeChatMediaNote[]>(() => [...(initial.notes ?? [])])
  const [pending, setPending] = useState<NativeChatMediaNote | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftText, setDraftText] = useState('')
  const [confirm, setConfirm] = useState<NativeChatNotesConfirm | null>(null)
  const [status, setStatus] = useState<NativeChatNotesStatus | null>(null)
  // Every change to the notes can be undone and redone, as in Orca's other annotation tools.
  const [past, setPast] = useState<NotesSnapshot[]>([])
  const [future, setFuture] = useState<NotesSnapshot[]>([])
  // While Close prepares the marked image, the notes it draws can't change under it.
  const lockedRef = useRef(false)
  const [locked, setLockedState] = useState(false)
  const setLocked = useCallback((next: boolean) => {
    lockedRef.current = next
    setLockedState(next)
  }, [])
  // Empty states show the current original. Restoring marks must restore the image they were drawn on.
  const [restoredSrc, setRestoredSrc] = useState<string>()
  if (restoredSrc && !notes.length) {
    setRestoredSrc(undefined)
  }
  // A pending pin holds its frame, but only committed notes belong in Undo history.
  const imageSrc = notes.length || pending ? (restoredSrc ?? initial.imageSrc) : undefined
  const snapshot = useMemo(
    () => ({ notes, imageSrc: notes.length ? imageSrc : undefined }),
    [notes, imageSrc]
  )
  const record = useCallback(() => {
    setPast((current) => [...current.slice(1 - HISTORY_MAX), snapshot])
    setFuture([])
  }, [snapshot])

  const editing = editingId ? (notes.find((note) => note.id === editingId) ?? null) : null
  // Opening a note to read it is not a change; only different words are unsaved.
  const text = draftText.trim()
  const hasUnadded = text !== '' && Boolean(pending || (editing && text !== editing.text))

  const closeEditor = useCallback(() => {
    setPending(null)
    setEditingId(null)
    setDraftText('')
    setConfirm(null)
  }, [])

  /** Starts a note on a new mark; false when the user must first add or discard the open one. */
  const place = useCallback(
    (mark: NativeChatNoteMark, time?: number): boolean => {
      if (lockedRef.current) {
        return false
      }
      if (hasUnadded) {
        setConfirm({ reason: 'replace' })
        return false
      }
      const frames = groupNativeChatNotesByFrame(notes)
      const newFrame = !frames.some((group) => nativeChatSameNoteFrame(group[0]?.time, time))
      if (newFrame && frames.length >= NATIVE_CHAT_NOTE_MAX_FRAMES) {
        setStatus({ kind: 'frame-limit' })
        return false
      }
      setStatus(null)
      setEditingId(null)
      setDraftText('')
      setPending({
        id: nextNoteId(),
        number: offset + notes.length + 1,
        text: '',
        mark,
        ...(time === undefined ? {} : { time })
      })
      return true
    },
    [hasUnadded, notes, offset]
  )

  const open = useCallback(
    (id: string): boolean => {
      if (lockedRef.current) {
        return false
      }
      if (hasUnadded) {
        setConfirm({ reason: 'replace' })
        return false
      }
      const note = notes.find((entry) => entry.id === id)
      if (!note) {
        return false
      }
      setPending(null)
      setEditingId(id)
      setDraftText(note.text)
      return true
    },
    [hasUnadded, notes]
  )

  /** Adds the open note or saves the change; false when there are no words to keep. */
  const commit = useCallback((): boolean => {
    if (!text || lockedRef.current) {
      return false
    }
    record()
    if (pending) {
      setNotes((current) => [...current, { ...pending, text }])
    } else if (editingId) {
      setNotes((current) =>
        current.map((note) => (note.id === editingId ? { ...note, text } : note))
      )
    }
    closeEditor()
    return true
  }, [closeEditor, editingId, pending, record, text])

  const remove = useCallback(
    (id: string) => {
      const at = notes.findIndex((note) => note.id === id)
      if (at === -1 || lockedRef.current) {
        return
      }
      record()
      setNotes(
        renumberNativeChatNotes(
          notes.filter((note) => note.id !== id),
          offset
        )
      )
      setPending((current) => (current ? { ...current, number: current.number - 1 } : current))
      if (editingId === id) {
        closeEditor()
      }
      setStatus({ kind: 'removed' })
    },
    [closeEditor, editingId, notes, offset, record]
  )

  const clear = useCallback(() => {
    if (notes.length === 0 || lockedRef.current) {
      return
    }
    // Words not yet added would be lost with no Undo: they are added or discarded first, then Clear
    // goes on (the viewer finishes it once the answered note is settled).
    if (hasUnadded) {
      setConfirm({ reason: 'clear' })
      return
    }
    record()
    setNotes([])
    closeEditor()
    setStatus({ kind: 'removed' })
  }, [closeEditor, hasUnadded, notes, record])

  // History must keep a pending pin on its image and an unsaved edit on its note.
  function historyTarget(entry?: NotesSnapshot): NotesSnapshot | undefined {
    const changesImage = pending && entry?.imageSrc && entry.imageSrc !== initial.imageSrc
    const losesEdit = hasUnadded && editingId && !entry?.notes.some((note) => note.id === editingId)
    return locked || changesImage || losesEdit ? undefined : entry
  }
  const previous = historyTarget(past.at(-1))
  const next = historyTarget(future[0])
  const removedCount = Math.max(0, (previous?.notes.length ?? 0) - notes.length)

  const applyHistory = useCallback(
    ({ notes: shown, imageSrc: src }: NotesSnapshot) => {
      if (lockedRef.current) {
        return false
      }
      setRestoredSrc(src)
      setNotes(shown)
      setPending((current) => (current ? { ...current, number: offset + shown.length + 1 } : null))
      const restored = editingId && shown.find((note) => note.id === editingId)
      if (editingId && !restored) {
        closeEditor()
      } else if (restored && editing) {
        setDraftText((draft) => (draft === editing.text ? restored.text : draft))
      }
      setStatus(null)
      return true
    },
    [closeEditor, editing, editingId, offset]
  )

  const undo = useCallback((): boolean => {
    if (!previous || !applyHistory(previous)) {
      return false
    }
    setPast(past.slice(0, -1))
    setFuture((current) => [snapshot, ...current])
    return true
  }, [applyHistory, past, previous, snapshot])

  const redo = useCallback((): boolean => {
    if (!next || !applyHistory(next)) {
      return false
    }
    setFuture(future.slice(1))
    setPast((current) => [...current, snapshot])
    return true
  }, [applyHistory, future, next, snapshot])

  /** Notes held from an earlier visit, once the viewer knows its chat. */
  const restore = useCallback(
    (held: readonly NativeChatMediaNote[]) => setNotes(renumberNativeChatNotes([...held], offset)),
    [offset]
  )

  const move = useCallback(
    (id: string, mark: NativeChatNoteMark) => {
      if (lockedRef.current) {
        return
      }
      setPending((current) => (current?.id === id ? { ...current, mark } : current))
      if (notes.some((note) => note.id === id)) {
        record()
        setNotes((current) => current.map((note) => (note.id === id ? { ...note, mark } : note)))
      }
    },
    [notes, record]
  )

  // Typing waits too: words typed after Close captured the note would be lost when it closes.
  const typeDraftText = useCallback((text: string) => {
    if (!lockedRef.current) {
      setDraftText(text)
    }
  }, [])

  const imageSources = useMemo(
    () => [...new Set([...past, snapshot, ...future].flatMap((state) => state.imageSrc ?? []))],
    [past, snapshot, future]
  )
  // The video frames Undo or Redo can bring notes back on: their captures are kept too.
  const historyTimes = useMemo(
    () => [
      ...new Set(
        [...past, ...future].flatMap((state) =>
          state.notes.flatMap((note) => (note.time === undefined ? [] : [note.time]))
        )
      )
    ],
    [future, past]
  )
  return useMemo(
    () => ({
      notes,
      historyTimes,
      imageSources,
      imageSrc,
      pending,
      editing,
      draftText,
      setDraftText: typeDraftText,
      hasUnadded,
      confirm,
      setConfirm,
      status,
      setStatus,
      canUndo: past.length > 0,
      canApplyRemovalUndo: removedCount > 0,
      removedCount,
      canRedo: future.length > 0,
      locked,
      setLocked,
      place,
      open,
      commit,
      closeEditor,
      remove,
      clear,
      undo,
      redo,
      restore,
      move
    }),
    [
      notes,
      historyTimes,
      imageSources,
      imageSrc,
      pending,
      editing,
      draftText,
      hasUnadded,
      confirm,
      status,
      past,
      removedCount,
      future,
      locked,
      setLocked,
      typeDraftText,
      redo,
      restore,
      place,
      open,
      commit,
      closeEditor,
      remove,
      clear,
      undo,
      move
    ]
  )
}

export type NativeChatNotesEditor = ReturnType<typeof useNativeChatNotesEditor>
