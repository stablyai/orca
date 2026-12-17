import { useCallback, useMemo, useRef, useState } from 'react'
import {
  nativeChatSameNoteMark,
  renumberNativeChatNotes,
  type NativeChatMediaNote,
  type NativeChatNoteMark
} from './native-chat-media-notes'
import {
  exceedsFrameLimit,
  useNotesHistoryMedia,
  type NotesSnapshot
} from './native-chat-notes-history-media'

/** What the panel's prompt asks about: an unadded note, or an unsaved change to one. */
export type NativeChatNotesConfirm = { reason: 'close' | 'done' | 'replace' | 'cancel' | 'clear' }

export type NativeChatNotesStatus =
  | { kind: 'removed' }
  | { kind: 'frame-limit' }
  /** `discard`: Close's way out when the notes can't go to the message box (closes without them);
   *  `copy` takes their text to the clipboard first, so Discard need not lose them. */
  | { kind: 'error'; message: string; discard?: () => void; copy?: (close?: boolean) => void }

/** Undo steps kept per viewer. */
const HISTORY_MAX = 50
const EMPTY_DRAFT = { text: '', edited: false }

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
  const [{ text: draftText, edited }, setDraft] = useState(EMPTY_DRAFT)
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
  const text = draftText.trim()
  const hasUnadded = edited && text !== ''

  const closeEditor = useCallback(() => {
    setPending(null)
    setEditingId(null)
    setDraft(EMPTY_DRAFT)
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
      const pin = {
        id: nextNoteId(),
        number: offset + notes.length + 1,
        text: '',
        mark,
        ...(time === undefined ? {} : { time })
      }
      if (exceedsFrameLimit(notes, pin)) {
        setStatus({ kind: 'frame-limit' })
        return false
      }
      setStatus(null)
      setEditingId(null)
      setDraft(EMPTY_DRAFT)
      setPending(pin)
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
      setDraft({ text: note.text, edited: false })
      return true
    },
    [hasUnadded, notes]
  )

  /** Adds the open note or saves the change; false when there are no words to keep. */
  const commit = useCallback((): boolean => {
    if (!text || lockedRef.current) {
      return false
    }
    if (pending) {
      record()
      setNotes((current) => [...current, { ...pending, text }])
    } else if (editing && editing.text.trim() !== text) {
      record()
      setNotes((current) => current.map((n) => (n.id === editing.id ? { ...n, text } : n)))
    }
    closeEditor()
    return true
  }, [closeEditor, editing, pending, record, text])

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
    if (!entry || locked || exceedsFrameLimit(entry.notes, pending)) {
      return undefined
    }
    const changesImage = pending && entry.imageSrc && entry.imageSrc !== initial.imageSrc
    const losesEdit = edited && editingId && !entry.notes.some((note) => note.id === editingId)
    return changesImage || losesEdit ? undefined : entry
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
      } else if (restored) {
        setDraft((draft) => (draft.edited ? draft : { text: restored.text, edited: false }))
      }
      setStatus(null)
      return true
    },
    [closeEditor, editingId, offset]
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
    (held: readonly NativeChatMediaNote[]) => {
      if (exceedsFrameLimit(held, pending)) {
        setStatus({ kind: 'frame-limit' })
        return
      }
      setNotes(renumberNativeChatNotes([...held], offset))
    },
    [offset, pending]
  )

  const move = useCallback(
    (id: string, mark: NativeChatNoteMark) => {
      if (lockedRef.current) {
        return
      }
      setPending((current) => (current?.id === id ? { ...current, mark } : current))
      if (notes.some((note) => note.id === id && !nativeChatSameNoteMark(note.mark, mark))) {
        record()
        setNotes((current) => current.map((note) => (note.id === id ? { ...note, mark } : note)))
      }
    },
    [notes, record]
  )

  // Only typing can revert an edit. Undo may pass through a saved version with the same words.
  const typeDraftText = useCallback(
    (value: string) => {
      if (!lockedRef.current) {
        setDraft({ text: value, edited: value.trim() !== (editing?.text.trim() ?? '') })
      }
    },
    [editing?.text]
  )

  const { imageSources, historyTimes } = useNotesHistoryMedia(past, snapshot, future)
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
