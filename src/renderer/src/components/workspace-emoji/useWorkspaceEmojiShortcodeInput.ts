import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  applyWorkspaceEmojiSuggestion,
  completeWorkspaceEmojiShortcodesTypedBeforeLoad,
  getActiveWorkspaceEmojiShortcode,
  replaceCompletedWorkspaceEmojiShortcode,
  searchWorkspaceEmojiShortcodes,
  type WorkspaceEmojiReplacement
} from '@/lib/workspace/display/workspace-emoji-shortcodes'
import {
  isWorkspaceEmojiShortcodeDatasetLoaded,
  loadWorkspaceEmojiShortcodeDataset,
  useWorkspaceEmojiShortcodeDataset
} from '@/lib/workspace/display/workspace-emoji-shortcode-dataset'
import type { StandardEmojiShortcodeEntry } from '../../../../shared/text/emoji-shortcode-catalog'

type WorkspaceEmojiShortcodeInputOptions = {
  disabled?: boolean
  inputRef: RefObject<HTMLInputElement | null>
  /** The field's maxLength; it stops typing only, so a replacement that would pass it is not applied. */
  maxLength?: number
  onValueChange: (value: string) => void
  value: string
}

export function useWorkspaceEmojiShortcodeInput({
  disabled = false,
  inputRef,
  maxLength,
  onValueChange,
  value
}: WorkspaceEmojiShortcodeInputOptions) {
  const [cursor, setCursor] = useState<number | null>(null)
  const [commandValue, setCommandValue] = useState('')
  const focusFrameRef = useRef<number | null>(null)
  const activeShortcode = useMemo(
    () => getActiveWorkspaceEmojiShortcode(value, cursor),
    [cursor, value]
  )
  const datasetReady = useWorkspaceEmojiShortcodeDataset(!disabled)
  const suggestions = useMemo(
    () =>
      activeShortcode && datasetReady ? searchWorkspaceEmojiShortcodes(activeShortcode.query) : [],
    [activeShortcode, datasetReady]
  )
  const open = !disabled && activeShortcode !== null && suggestions.length > 0
  const resolvedCommandValue = suggestions.some(
    (suggestion) => `emoji:${suggestion.shortcode}` === commandValue
  )
    ? commandValue
    : suggestions[0]
      ? `emoji:${suggestions[0].shortcode}`
      : ''
  const selectedSuggestion =
    suggestions.find((suggestion) => `emoji:${suggestion.shortcode}` === resolvedCommandValue) ??
    null

  const cancelFocusFrame = useCallback(() => {
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current)
      focusFrameRef.current = null
    }
  }, [])

  useEffect(() => cancelFocusFrame, [cancelFocusFrame])

  const applyReplacement = useCallback(
    (replacement: WorkspaceEmojiReplacement, restoreCaret = true): boolean => {
      // Why: cutting the result to fit would drop the user's text after the shortcode, or half an emoji.
      if (maxLength !== undefined && replacement.value.length > maxLength) {
        return false
      }
      onValueChange(replacement.value)
      setCursor(null)
      cancelFocusFrame()
      if (!restoreCaret) {
        return true
      }
      focusFrameRef.current = requestAnimationFrame(() => {
        focusFrameRef.current = null
        inputRef.current?.focus({ preventScroll: true })
        inputRef.current?.setSelectionRange(replacement.cursor, replacement.cursor)
      })
      return true
    },
    [cancelFocusFrame, inputRef, maxLength, onValueChange]
  )

  // An edit made before the dataset resolved skipped completion; re-run it once when the dataset lands.
  const skippedCompletionRef = useRef(false)
  useEffect(() => {
    if (!datasetReady || !skippedCompletionRef.current) {
      return
    }
    skippedCompletionRef.current = false
    const completedEmoji = completeWorkspaceEmojiShortcodesTypedBeforeLoad(value, cursor)
    if (completedEmoji) {
      // The dataset can land after the user moved on; do not pull focus back.
      applyReplacement(completedEmoji, document.activeElement === inputRef.current)
    }
  }, [applyReplacement, cursor, datasetReady, inputRef, value])

  const handleValueChange = useCallback(
    (
      nextValue: string,
      nextCursor: number | null = inputRef.current?.selectionStart ?? nextValue.length
    ) => {
      if (!isWorkspaceEmojiShortcodeDatasetLoaded()) {
        skippedCompletionRef.current = true
        void loadWorkspaceEmojiShortcodeDataset()
      }
      const completedEmoji = replaceCompletedWorkspaceEmojiShortcode(nextValue, nextCursor)
      if (completedEmoji && applyReplacement(completedEmoji)) {
        return
      }
      onValueChange(nextValue)
      setCursor(nextCursor)
    },
    [applyReplacement, inputRef, onValueChange]
  )

  const syncCursor = useCallback(
    (input = inputRef.current) => setCursor(input?.selectionStart ?? null),
    [inputRef]
  )

  const close = useCallback(() => setCursor(null), [])

  const selectSuggestion = useCallback(
    (suggestion: StandardEmojiShortcodeEntry) => {
      if (!activeShortcode) {
        return
      }
      if (!applyReplacement(applyWorkspaceEmojiSuggestion(value, activeShortcode, suggestion))) {
        setCursor(null)
      }
    },
    [activeShortcode, applyReplacement, value]
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>): boolean => {
      if (!open) {
        return false
      }
      if (isImeCompositionKeyDown(event)) {
        event.stopPropagation()
        return true
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        event.stopPropagation()
        const selectedIndex = suggestions.findIndex(
          (suggestion) => `emoji:${suggestion.shortcode}` === resolvedCommandValue
        )
        const direction = event.key === 'ArrowDown' ? 1 : -1
        const nextIndex = (selectedIndex + direction + suggestions.length) % suggestions.length
        setCommandValue(`emoji:${suggestions[nextIndex].shortcode}`)
        return true
      }
      const acceptsSuggestion =
        (event.key === 'Enter' &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !event.shiftKey) ||
        (event.key === 'Tab' && !event.shiftKey)
      if (acceptsSuggestion && selectedSuggestion) {
        event.preventDefault()
        event.stopPropagation()
        selectSuggestion(selectedSuggestion)
        return true
      }
      if (event.key === 'Escape') {
        event.stopPropagation()
        close()
        return true
      }
      return false
    },
    [close, open, resolvedCommandValue, selectSuggestion, selectedSuggestion, suggestions]
  )

  return {
    close,
    commandValue: resolvedCommandValue,
    handleKeyDown,
    handleValueChange,
    onCommandValueChange: setCommandValue,
    open,
    selectSuggestion,
    suggestions,
    syncCursor
  }
}
