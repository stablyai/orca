import { useCallback, useMemo, useState } from 'react'
import { placePickedLines, type LineRange } from '../diff-state/mobile-diff-line-changes'
import type { MobileDiffLine } from '../diff-state/mobile-diff-lines'
import { newMobileDiffCommentId } from './mobile-diff-comments'
import type { DiffCommentActions, RenderableDiffLine } from './mobile-review-comment-state'

type OpenNote = { id: string; pickedAt: LineRange; lines: readonly RenderableDiffLine[] }

/**
 * The note open under a line of a session's diff. The lines hold still under it, and it is saved on
 * the line it was picked on, wherever an agent's edit has put that line since.
 */
export function useSessionDiffNote(input: {
  actions: DiffCommentActions | undefined
  filePath: string
  /** The lines as last read, and as drawn. */
  latest: readonly MobileDiffLine[] | null
  drawn: readonly RenderableDiffLine[]
  draft: string
  onSaved: (body: string) => void
}) {
  const { actions, filePath, latest, draft, onSaved } = input
  const [note, setNote] = useState<OpenNote | null>(null)
  const lines = note?.lines ?? input.drawn
  const place = useMemo(
    () => note && latest && placePickedLines({ ...note.pickedAt, lines: note.lines }, latest),
    [latest, note]
  )

  const startNote = useCallback(
    (line: number) => {
      setNote({ id: newMobileDiffCommentId(), pickedAt: { startLine: line, line }, lines })
      void actions?.readAgain()
    },
    [actions, lines]
  )
  const closeNote = useCallback(() => setNote(null), [])
  const saveNote = useCallback(() => {
    if (!note || !place || !actions) {
      return
    }
    const { id, pickedAt } = note
    const readLine = async () => {
      const doc = await actions.readAgain()
      if (doc?.status === 'error') {
        throw new Error(doc.message)
      }
      return doc?.status === 'ready' && doc.kind === 'diff'
        ? (placePickedLines({ ...pickedAt, lines: note.lines }, doc.lines)?.line ?? null)
        : null
    }
    void actions.onAdd({ id, filePath, pickedAt, body: draft }, readLine).then((added) => {
      if (added) {
        setNote((open) => (open === note ? null : open))
        onSaved(draft)
      }
    })
  }, [actions, draft, filePath, note, onSaved, place])

  return {
    lines,
    noteId: note?.id ?? null,
    noteLine: note?.pickedAt.line ?? null,
    /** An edit took that line away, so the note has nowhere to go. */
    lineGone: note !== null && place === null,
    startNote,
    closeNote,
    saveNote
  }
}
