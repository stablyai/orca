import { useMemo, useRef } from 'react'
import { currentFocusTarget, returnFocusFromBody } from '@/components/languages/focus-return'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store'
import { focusFrontPane } from '@/components/tab-group/front-pane-focus'
import { isTerminalImeInputContextRefocusPending } from '@/lib/text-input/ime/terminal-ime-input-context-refresh'
import { getFrontOpenDialog, isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { isFloatingWorkspaceInUse } from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'

/** Back to `opener`; a dialog picked in search has none left on the page, so the front tab gets the keyboard. */
export function returnFocusAfterCancel(
  opener: HTMLElement | null | undefined,
  fromFloatingWorkspace = false
): void {
  returnFocusFromBody(opener)
  // On macOS a terminal takes the keyboard back one frame later.
  if (opener && isTerminalImeInputContextRefocusPending(opener)) {
    return
  }
  // A dialog still open under this one keeps the keyboard, also when its opener can no longer take it.
  if (isModalBackdropShown()) {
    returnFocusFromBody(getFrontOpenDialog())
    return
  }
  const state = useAppStore.getState()
  if (fromFloatingWorkspace) {
    // Never the pane behind it: the user's next keys were meant for the panel.
    if (selectFloatingWorkspacePanelVisible(state)) {
      focusFrontPane(FLOATING_TERMINAL_WORKTREE_ID)
    }
    return
  }
  if (state.activeWorktreeId && selectWorkspaceShown(state, state.activeWorktreeId)) {
    focusFrontPane(state.activeWorktreeId)
  }
}

/** For a dialog without a trigger; only a close after `markCancelled` returns the keyboard. A button's menu may not have focused its button yet: pass `typingFocusTarget` there. */
export function useCancelledDialogFocus(getOpener: () => HTMLElement | null = currentFocusTarget): {
  markCancelled: () => void
  focusProps: { onOpenAutoFocus: () => void; onCloseAutoFocus: () => void }
} {
  const openerRef = useRef<HTMLElement | null>(null)
  const fromFloatingWorkspaceRef = useRef(false)
  const cancelledRef = useRef(false)
  return useMemo(
    () => ({
      markCancelled: () => {
        cancelledRef.current = true
      },
      focusProps: {
        onOpenAutoFocus: () => {
          cancelledRef.current = false
          openerRef.current = getOpener()
          fromFloatingWorkspaceRef.current = isFloatingWorkspaceInUse()
        },
        onCloseAutoFocus: () => {
          if (cancelledRef.current) {
            returnFocusAfterCancel(openerRef.current, fromFloatingWorkspaceRef.current)
          }
        }
      }
    }),
    [getOpener]
  )
}
