import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import { getMarkdownReviewHighlightedText } from '@/lib/editor/markdown/review-notes/markdown-review-notes'
import {
  discardUnsentReviewText,
  hasUnsentReviewText,
  isSendingReviewText
} from '@/lib/source-control/review/comments/use-unsent-review-text'
import { mapDiffCommentDraftThroughEdit } from '../../../diff-comments/diff-comment-draft-remap'
import type { MarkdownPreviewAnnotationQuote } from './markdown-preview-block-model'

/** The note being written in a preview. Its text is kept separately, under the same key. */
type OpenPreviewNote = {
  id: symbol
  /** The block it is about, named by its lines in `content`. */
  blockKey: string
  content: string
  /** Text selected in the block when the box opened; the note quotes it instead of the whole block. */
  selectedText?: string
  /** The block holding the box while `shownIn` is rendered; null when there is none. */
  shownKey: string | null
  shownIn: string
  /** The block's rendered quote, kept for when the block is gone. */
  blockQuote?: MarkdownPreviewAnnotationQuote
  /** The Markdown of the block, once that is gone. */
  lostText?: string
}

// Session memory, like the unsent text, so a note comes back with its preview.
const openNotes = new Map<string, OpenPreviewNote>()
const MAX_HELD_PREVIEWS = 50

function holdNote(noteKey: string, note: OpenPreviewNote): void {
  openNotes.delete(noteKey)
  openNotes.set(noteKey, note)
  const [oldest] = openNotes
  if (openNotes.size > MAX_HELD_PREVIEWS && oldest) {
    openNotes.delete(oldest[0])
    // Without its place, the text would turn up in the next note, about something else.
    discardUnsentReviewText(oldest[0])
  }
}

function parseBlockKey(blockKey: string): { tag: string; startLine: number; lineNumber: number } {
  const [tag, lines] = blockKey.split(':')
  const [startLine, lineNumber] = lines.split('-').map(Number)
  return { tag, startLine, lineNumber }
}

/** The key of the note's block in `to`; null when its text is no longer there. */
function moveBlockKey(blockKey: string, from: string, to: string, isLost: boolean): string | null {
  const { tag, ...lines } = parseBlockKey(blockKey)
  const oldLines = from.split(/\r\n|\r|\n/)
  const newLines = to.split(/\r\n|\r|\n/)
  const moved = mapDiffCommentDraftThroughEdit(lines, oldLines, newLines)
  if (moved) {
    return `${tag}:${moved.startLine}-${moved.lineNumber}`
  }
  // Only its wording changed; with any other edit, or once it was gone, these lines may hold another text.
  const onlyReworded =
    !isLost &&
    oldLines.length === newLines.length &&
    oldLines.every(
      (line, index) =>
        line === newLines[index] || (index + 1 >= lines.startLine && index < lines.lineNumber)
    )
  return onlyReworded ? blockKey : null
}

function placeNote(
  note: OpenPreviewNote,
  movedKey: string | null,
  content: string,
  root: HTMLElement,
  largePreview: boolean
): Partial<OpenPreviewNote> {
  // A large preview renders its blocks later and only near the viewport, so they can't be looked up.
  const keys = largePreview
    ? []
    : Array.from(root.querySelectorAll('[data-annotation-block-key]'), (block) =>
        block.getAttribute('data-annotation-block-key')!
      )
  if (movedKey && (largePreview || keys.includes(movedKey))) {
    return {
      blockKey: movedKey,
      content,
      shownKey: movedKey,
      shownIn: content,
      lostText: undefined
    }
  }
  // Keep the old anchor: a file that is emptied and written again still finds its block.
  const { lineNumber } = parseBlockKey(movedKey ?? note.blockKey)
  const next = keys.find((key) => parseBlockKey(key).lineNumber >= lineNumber) ?? keys.at(-1)
  return {
    shownKey: next ?? null,
    shownIn: content,
    lostText:
      note.lostText ?? getMarkdownReviewHighlightedText(note.content, parseBlockKey(note.blockKey))
  }
}

/** Keeps the note being written on its text while the file changes, and with its preview when that leaves. */
export function useMarkdownPreviewOpenNote({
  noteKey,
  displayedContent,
  rootRef,
  largePreview
}: {
  /** Names the preview and whose notes it shows. */
  noteKey: string
  /** What the blocks on screen were rendered from; a large preview shows a change later. */
  displayedContent: string
  rootRef: RefObject<HTMLElement | null>
  largePreview: boolean
}) {
  const [note, setNote] = useState(() => openNotes.get(noteKey) ?? null)
  const [previousNoteKey, setPreviousNoteKey] = useState(noteKey)
  if (previousNoteKey !== noteKey) {
    setPreviousNoteKey(noteKey)
    setNote(openNotes.get(noteKey) ?? null)
  }
  const { blockKey, content, shownIn } = note ?? {}
  const isLost = note?.lostText !== undefined
  const movedKey = useMemo(
    () =>
      blockKey === undefined || content === undefined || shownIn === displayedContent
        ? null
        : moveBlockKey(blockKey, content, displayedContent, isLost),
    [blockKey, content, displayedContent, isLost, shownIn]
  )
  const activeAnnotationBlockKey = note && (shownIn === displayedContent ? note.shownKey : movedKey)
  const activeAnnotationBlockKeyRef = useRef(activeAnnotationBlockKey)
  const annotationTakesFocusRef = useRef(false)

  useLayoutEffect(() => {
    if (note && note.shownIn !== displayedContent && rootRef.current) {
      const placement = placeNote(note, movedKey, displayedContent, rootRef.current, largePreview)
      setNote((current) => current && { ...current, ...placement })
    }
  }, [displayedContent, largePreview, movedKey, note, rootRef])

  useEffect(() => {
    activeAnnotationBlockKeyRef.current = activeAnnotationBlockKey
  }, [activeAnnotationBlockKey])

  useEffect(() => {
    if (!note) {
      return
    }
    holdNote(noteKey, note)
    return () => {
      if (!hasUnsentReviewText(noteKey)) {
        openNotes.delete(noteKey)
      }
    }
  }, [note, noteKey])

  const openAnnotation = useCallback(
    (blockKey: string, selectedText?: string): void => {
      // The text on its way out still belongs to the block it was written on.
      if (isSendingReviewText(noteKey)) {
        return
      }
      activeAnnotationBlockKeyRef.current = blockKey
      annotationTakesFocusRef.current = true
      setNote({
        id: Symbol(blockKey),
        blockKey,
        content: displayedContent,
        selectedText,
        shownKey: blockKey,
        shownIn: displayedContent
      })
    },
    [displayedContent, noteKey]
  )

  const keepAnnotationQuote = useCallback(
    (quote: MarkdownPreviewAnnotationQuote | undefined): void => {
      setNote((current) =>
        !current ||
        (current.blockQuote?.cardText === quote?.cardText &&
          current.blockQuote?.isCut === quote?.isCut)
          ? current
          : { ...current, blockQuote: quote }
      )
    },
    []
  )

  /** Closes that note only, so a finished save leaves a box opened since. */
  const closeAnnotation = useCallback(
    (id: symbol | undefined): void => {
      if (openNotes.get(noteKey)?.id === id) {
        openNotes.delete(noteKey)
      }
      setNote((current) => (current?.id === id ? null : current))
    },
    [noteKey]
  )

  return {
    activeAnnotationBlockKey,
    activeAnnotationBlockKeyRef,
    activeAnnotationId: note?.id,
    activeAnnotationText: note?.selectedText,
    lostAnnotationText: note?.lostText,
    lostAnnotationQuote: note?.lostText === undefined ? undefined : note.blockQuote,
    annotationTakesFocusRef,
    annotationTextKey: noteKey,
    openAnnotation,
    keepAnnotationQuote,
    closeAnnotation
  }
}

export type MarkdownPreviewOpenNote = ReturnType<typeof useMarkdownPreviewOpenNote>
