import { useCallback, useEffect, useRef } from 'react'
import type { SidebarThread } from './thread-history'

/** Keeps keyboard focus in the list when the focused row moves between open and Done. */
export function useThreadMoveFocus(
  threads: readonly SidebarThread[],
  doneThreads: readonly SidebarThread[]
) {
  const listRef = useRef<HTMLDivElement>(null)
  const focusAfterMove = useRef<HTMLButtonElement | null>(null)
  const restoreFocusAfterMove = useCallback((button: HTMLButtonElement) => {
    focusAfterMove.current = button
  }, [])
  useEffect(() => {
    const previous = focusAfterMove.current
    // Still in place: the move can wait on a prompt and the chat's host.
    if (!previous || previous.isConnected) {
      return
    }
    focusAfterMove.current = null
    if (document.activeElement === document.body) {
      const target =
        listRef.current?.querySelector<HTMLButtonElement>(
          '[data-thread-target][aria-expanded]:enabled'
        ) ?? listRef.current?.querySelector<HTMLButtonElement>('[data-thread-target]')
      target?.focus()
    }
  }, [threads, doneThreads])
  return { listRef, restoreFocusAfterMove }
}
