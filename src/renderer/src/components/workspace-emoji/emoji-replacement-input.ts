import { useEffect, useRef, useState, type RefObject } from 'react'
import {
  completeWorkspaceEmojiShortcodesTypedBeforeLoad,
  type WorkspaceEmojiReplacement
} from '@/lib/workspace/display/workspace-emoji-shortcodes'

/** Sets text and caret at once: a key pressed before React renders would otherwise land elsewhere. */
export function writeReplacementToFocusedInput(
  input: HTMLInputElement | null,
  { cursor, value }: WorkspaceEmojiReplacement
): void {
  if (input && document.activeElement === input) {
    input.value = value
    input.setSelectionRange(cursor, cursor)
  }
}

/** Returns focus after a completion closes its popover, unless the user has typed since. */
export function scheduleReplacementFocus(
  frameRef: RefObject<number | null>,
  inputRef: RefObject<HTMLInputElement | null>,
  { cursor, value }: WorkspaceEmojiReplacement
): void {
  frameRef.current = requestAnimationFrame(() => {
    frameRef.current = null
    const input = inputRef.current
    if (input?.value === value) {
      input.focus({ preventScroll: true })
      input.setSelectionRange(cursor, cursor)
    }
  })
}

/** Completes shortcodes typed before the dataset loaded, once it lands. Set the returned ref on such an edit. */
export function useCompleteShortcodesOnLoad({
  applyReplacement,
  datasetReady,
  inputRef,
  value
}: {
  applyReplacement: (replacement: WorkspaceEmojiReplacement, refocus: boolean) => unknown
  datasetReady: boolean
  inputRef: RefObject<HTMLInputElement | null>
  value: string
}): RefObject<boolean> {
  const skippedCompletionRef = useRef(false)
  const [composing, setComposing] = useState(false)

  useEffect(() => {
    if (datasetReady && !composing) {
      return
    }
    const onComposition = (event: CompositionEvent): void =>
      setComposing(event.type === 'compositionstart')
    document.addEventListener('compositionstart', onComposition)
    document.addEventListener('compositionend', onComposition)
    return () => {
      document.removeEventListener('compositionstart', onComposition)
      document.removeEventListener('compositionend', onComposition)
    }
  }, [composing, datasetReady])

  useEffect(() => {
    // Rewriting the field during an IME composition would break the text being composed.
    if (!datasetReady || composing || !skippedCompletionRef.current) {
      return
    }
    skippedCompletionRef.current = false
    const completed = completeWorkspaceEmojiShortcodesTypedBeforeLoad(
      value,
      inputRef.current?.selectionStart
    )
    if (completed) {
      applyReplacement(completed, false)
    }
  }, [applyReplacement, composing, datasetReady, inputRef, value])

  return skippedCompletionRef
}
