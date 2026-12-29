import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { PendingWorkspaceEmojiShortcodes } from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import {
  applyWorkspaceEmojiSuggestion,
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
import {
  scheduleReplacementFocus,
  useCompleteShortcodesOnLoad,
  writeReplacementToFocusedInput
} from './emoji-replacement-input'
import type { StandardEmojiShortcodeEntry } from '../../../../shared/text/emoji-shortcode-catalog'

type WorkspaceEmojiShortcodeInputOptions = {
  disabled?: boolean
  inputRef: RefObject<HTMLInputElement | null>
  /** The field's maxLength; it stops typing only, so a replacement that would pass it is not applied. */
  maxLength?: number
  onValueChange: (value: string) => void
  pendingShortcodes: PendingWorkspaceEmojiShortcodes
  value: string
}

export function useWorkspaceEmojiShortcodeInput({
  disabled = false,
  inputRef,
  maxLength,
  onValueChange,
  pendingShortcodes,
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
    (replacement: WorkspaceEmojiReplacement, refocus = true): boolean => {
      // Why: cutting the result to fit would drop the user's text after the shortcode, or half an emoji.
      if (maxLength !== undefined && replacement.value.length > maxLength) {
        return false
      }
      writeReplacementToFocusedInput(inputRef.current, replacement)
      onValueChange(replacement.value)
      setCursor(null)
      cancelFocusFrame()
      if (refocus) {
        scheduleReplacementFocus(focusFrameRef, inputRef, replacement)
      }
      return true
    },
    [cancelFocusFrame, inputRef, maxLength, onValueChange]
  )

  useCompleteShortcodesOnLoad({
    applyReplacement,
    datasetReady,
    inputRef,
    pendingShortcodes,
    value
  })

  const handleValueChange = useCallback(
    (
      nextValue: string,
      nextCursor: number | null = inputRef.current?.selectionStart ?? nextValue.length
    ) => {
      if (!isWorkspaceEmojiShortcodeDatasetLoaded()) {
        void loadWorkspaceEmojiShortcodeDataset()
      }
      pendingShortcodes.edit(nextValue, nextCursor, inputRef.current?.selectionEnd)
      const completedEmoji = replaceCompletedWorkspaceEmojiShortcode(nextValue, nextCursor)
      if (completedEmoji && applyReplacement(completedEmoji)) {
        return
      }
      onValueChange(nextValue)
      setCursor(nextCursor)
    },
    [applyReplacement, inputRef, onValueChange, pendingShortcodes]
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
