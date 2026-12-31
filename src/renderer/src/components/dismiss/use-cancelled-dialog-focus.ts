import { useMemo, useRef } from 'react'
import { currentFocusTarget, returnFocusFromBody } from '@/components/languages/focus-return'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store'
import { focusFrontPane } from '@/components/tab-group/front-pane-focus'
import { isTerminalImeInputContextRefocusPending } from '@/lib/text-input/ime/terminal-ime-input-context-refresh'

/** Back to `opener`; a dialog picked in search has none left on the page, so the front tab gets the keyboard. */
export function returnFocusAfterCancel(opener: HTMLElement | null | undefined): void {
  returnFocusFromBody(opener)
  // On macOS a terminal takes the keyboard back one frame later.
  if (opener && isTerminalImeInputContextRefocusPending(opener)) {
    return
  }
  const state = useAppStore.getState()
  if (state.activeWorktreeId && selectWorkspaceShown(state, state.activeWorktreeId)) {
    focusFrontPane(state.activeWorktreeId)
  }
}

/** For a dialog without a trigger; only a close after `markCancelled` returns the keyboard. */
export function useCancelledDialogFocus(): {
  markCancelled: () => void
  focusProps: { onOpenAutoFocus: () => void; onCloseAutoFocus: () => void }
} {
  const openerRef = useRef<HTMLElement | null>(null)
  const cancelledRef = useRef(false)
  return useMemo(
    () => ({
      markCancelled: () => {
        cancelledRef.current = true
      },
      focusProps: {
        onOpenAutoFocus: () => {
          cancelledRef.current = false
          openerRef.current = currentFocusTarget()
        },
        onCloseAutoFocus: () => {
          if (cancelledRef.current) {
            returnFocusAfterCancel(openerRef.current)
          }
        }
      }
    }),
    []
  )
}
