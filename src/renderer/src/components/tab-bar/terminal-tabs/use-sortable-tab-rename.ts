import { useCallback, useEffect, useRef, useState } from 'react'
import {
  RENAME_TERMINAL_TAB_EVENT,
  type RenameTerminalTabDetail
} from './terminal-tab-rename-request'
import { useBlurSaveOnUnmount } from '@/lib/text-input/focus/use-blur-save-on-unmount'

/** Snapshot rename text once, commit at most once, and handle only events addressed to this tab. */
const renameHandlersByTabId = new Map<string, () => void>()

function dispatchTerminalTabRename(event: Event): void {
  const detail = (event as CustomEvent<RenameTerminalTabDetail | undefined>).detail
  if (detail?.tabId) {
    renameHandlersByTabId.get(detail.tabId)?.()
  }
}

function subscribeTerminalTabRename(tabId: string, onRename: () => void): () => void {
  if (renameHandlersByTabId.size === 0) {
    window.addEventListener(RENAME_TERMINAL_TAB_EVENT, dispatchTerminalTabRename)
  }
  renameHandlersByTabId.set(tabId, onRename)
  return () => {
    if (renameHandlersByTabId.get(tabId) === onRename) {
      renameHandlersByTabId.delete(tabId)
    }
    if (renameHandlersByTabId.size === 0) {
      window.removeEventListener(RENAME_TERMINAL_TAB_EVENT, dispatchTerminalTabRename)
    }
  }
}

export function useSortableTabRename({
  tabId,
  title,
  customTitle,
  onSetCustomTitle,
  renamable = true
}: {
  tabId: string
  title: string
  customTitle?: string | null
  onSetCustomTitle: (tabId: string, title: string | null) => void
  /** False for a tab whose name is fixed, such as a bot's Home. */
  renamable?: boolean
}) {
  const [isEditing, setIsEditing] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const initialValueRef = useRef('')
  const renameFocusFrameRef = useRef<number | null>(null)
  // Why: onBlur fires during Input unmount; mark rename resolved so it can't re-commit and overwrite discarded edits.
  const committedOrCancelledRef = useRef(false)

  const handleRenameOpen = useCallback(() => {
    if (!renamable) {
      return
    }
    committedOrCancelledRef.current = false
    // Why: snapshot title once; don't refresh if tab.title changes mid-edit (e.g. OSC) so the user's edits aren't overwritten.
    const initial = customTitle ?? title
    initialValueRef.current = initial
    setRenameValue(initial)
    setIsEditing(true)
  }, [customTitle, title, renamable])

  const commitRename = useCallback(() => {
    if (committedOrCancelledRef.current) {
      return
    }
    committedOrCancelledRef.current = true
    const trimmed = renameValue.trim()
    // Why: leaving a prefilled display label untouched must not freeze synthetic titles (e.g. "orca · 2") as customTitle.
    if (!customTitle && trimmed === initialValueRef.current.trim()) {
      setIsEditing(false)
      return
    }
    onSetCustomTitle(tabId, trimmed.length > 0 ? trimmed : null)
    setIsEditing(false)
  }, [renameValue, customTitle, onSetCustomTitle, tabId])

  useBlurSaveOnUnmount(() => isEditing && !committedOrCancelledRef.current, commitRename)

  const cancelRename = useCallback(() => {
    committedOrCancelledRef.current = true
    setIsEditing(false)
  }, [])

  const setRenameInputElement = useCallback((input: HTMLInputElement | null) => {
    if (renameFocusFrameRef.current !== null) {
      cancelAnimationFrame(renameFocusFrameRef.current)
      renameFocusFrameRef.current = null
    }
    if (!input) {
      return
    }
    // Why: defer past Radix menu teardown/focus restore; key off input mount so title updates don't re-select edited text.
    renameFocusFrameRef.current = requestAnimationFrame(() => {
      renameFocusFrameRef.current = null
      input.focus()
      input.select()
    })
  }, [])

  // Update handler refs after commit so OSC churn cannot resubscribe listeners or abandoned renders publish stale handlers.
  const handleRenameOpenRef = useRef(handleRenameOpen)
  useEffect(() => {
    handleRenameOpenRef.current = handleRenameOpen
  }, [handleRenameOpen])

  useEffect(() => {
    return subscribeTerminalTabRename(tabId, () => handleRenameOpenRef.current())
  }, [tabId])

  return {
    isEditing,
    renameValue,
    setRenameValue,
    handleRenameOpen,
    commitRename,
    cancelRename,
    setRenameInputElement
  }
}
