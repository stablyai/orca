import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { useOpeningFocusRing } from '@/lib/keyboard/use-opening-focus-ring'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import type { SmartWorkspaceNameFieldProps } from '@/lib/workspace/creation/smart-workspace-name-field-model'
import type { SmartNameMode } from '#shared/new-workspace/smart-workspace-source-results'

type FieldState = {
  mode: SmartNameMode
  setMode: (mode: SmartNameMode) => void
  crossRepoPrompt?: unknown
}

function isTextField(element: Element | null): boolean {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLElement && element.isContentEditable)
  )
}

export function useSmartWorkspaceFieldFocusControls({
  props,
  state
}: {
  props: Pick<
    SmartWorkspaceNameFieldProps,
    'selectedSource' | 'inputRef' | 'githubNumberChoice'
  > & {
    disabled: boolean
    /** Where typing goes on after a pick; the pill itself without it. */
    focusAfterPick?: () => void
  }
  state: FieldState
}) {
  const { disabled, selectedSource, inputRef, focusAfterPick, githubNumberChoice } = props
  const { mode, setMode, crossRepoPrompt } = state
  const [open, setOpen] = useState(false)
  // The composer dialog opens focused on the name input, unless a source pill replaces it or a
  // disconnected project leaves it disabled (focus() on a disabled input does nothing).
  const nameInputFocusRing = useOpeningFocusRing(selectedSource === null && !disabled)
  const [emojiCommandValue, setEmojiCommandValue] = useState('')
  const [emojiCursor, setEmojiCursor] = useState<number | null>(null)
  const fieldRef = useRef<HTMLDivElement | null>(null)
  const localInputRef = useRef<HTMLInputElement | null>(null)
  const focusedSelectedSourceKeyRef = useRef<string | null>(null)
  const focusToKeepOnAutoSelectRef = useRef<Element | null>(null)
  const tabsListRef = useRef<HTMLDivElement | null>(null)
  const localInputFocusFrameRef = useRef<number | null>(null)
  const deferSourcePopoverUntilInteractionRef = useRef(true)
  useEffect(() => {
    if (disabled || mode === 'text' || crossRepoPrompt) {
      setOpen(false)
    }
  }, [disabled, mode, crossRepoPrompt])
  const selectedSourceFocusKey = selectedSource
    ? `${selectedSource.kind}:${selectedSource.label}:${selectedSource.url ?? ''}`
    : null
  const setSelectedSourceNode = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) {
        focusedSelectedSourceKeyRef.current = null
        return
      }
      if (
        !selectedSourceFocusKey ||
        focusedSelectedSourceKeyRef.current === selectedSourceFocusKey
      ) {
        return
      }
      focusedSelectedSourceKeyRef.current = selectedSourceFocusKey
      const focusToKeep = focusToKeepOnAutoSelectRef.current
      focusToKeepOnAutoSelectRef.current = null
      // Why: a background auto-select must not pull focus from a control the user moved to.
      if (focusToKeep !== null && focusToKeep === document.activeElement) {
        return
      }
      if (focusAfterPick) {
        focusAfterPick()
        return
      }
      // Why: input unmounts after row acceptance; focus the pill so the next Enter advances.
      node.focus({ preventScroll: true })
    },
    [
      focusAfterPick,
      focusToKeepOnAutoSelectRef,
      focusedSelectedSourceKeyRef,
      selectedSourceFocusKey
    ]
  )
  const cancelLocalInputFocusFrame = useCallback((): void => {
    if (localInputFocusFrameRef.current === null) {
      return
    }
    cancelAnimationFrame(localInputFocusFrameRef.current)
    localInputFocusFrameRef.current = null
  }, [localInputFocusFrameRef])
  const openSourcePopover = useCallback(
    (nextMode = mode): void => {
      if (!disabled && nextMode !== 'text') {
        deferSourcePopoverUntilInteractionRef.current = false
        setOpen(true)
      }
    },
    [disabled, mode]
  )
  const onScreen = useAppStateViewActive()
  const askInSourceList = useEffectEvent((): void => {
    // The Linear or Branches tab would hide the question behind its own filters.
    setMode('smart')
    openSourcePopover('smart')
    // Pressing Create dropped focus; typing that went on in another field keeps it.
    if (!isTextField(document.activeElement)) {
      localInputRef.current?.focus({ preventScroll: true })
    }
  })
  useEffect(() => {
    if (!githubNumberChoice) {
      return
    }
    // A start page the user left asks when they come back, not over the next screen.
    if (!onScreen) {
      setOpen(false)
      return
    }
    // An open list closes in a timer after the click on Create, so the question opens after that.
    const timer = setTimeout(() => askInSourceList(), 0)
    return () => clearTimeout(timer)
  }, [githubNumberChoice, onScreen])
  const handleSourcePopoverOpenChange = useCallback(
    (next: boolean): void => {
      if (disabled || selectedSource) {
        setOpen(false)
        return
      }
      if (next && deferSourcePopoverUntilInteractionRef.current) {
        return
      }
      setOpen(next)
    },
    [deferSourcePopoverUntilInteractionRef, disabled, selectedSource, setOpen]
  )
  // Stable so the memoized emoji picker button skips re-rendering on every keystroke.
  const handleEmojiPickerOpenChange = useCallback((pickerOpen: boolean): void => {
    if (pickerOpen) {
      // Why: the source results list and `:` suggestions would otherwise sit under the picker.
      setOpen(false)
      setEmojiCursor(null)
    }
  }, [])
  const setInputNode = useCallback(
    (node: HTMLInputElement | null) => {
      if (node === null) {
        cancelLocalInputFocusFrame()
      }
      localInputRef.current = node
      if (inputRef) {
        inputRef.current = node
      }
    },
    [cancelLocalInputFocusFrame, inputRef, localInputRef]
  )

  return {
    open,
    setOpen,
    nameInputFocusRing,
    emojiCommandValue,
    setEmojiCommandValue,
    emojiCursor,
    setEmojiCursor,
    fieldRef,
    localInputRef,
    tabsListRef,
    localInputFocusFrameRef,
    focusToKeepOnAutoSelectRef,
    setSelectedSourceNode,
    cancelLocalInputFocusFrame,
    openSourcePopover,
    handleSourcePopoverOpenChange,
    handleEmojiPickerOpenChange,
    setInputNode
  }
}
