import { useLayoutEffect, useRef } from 'react'
import type { useFileExplorerTreePaneState } from '../tree/use-file-explorer-tree-pane-state'
import type { useFileExplorerSelection } from '../selection/useFileExplorerSelection'

type PaneState = ReturnType<typeof useFileExplorerTreePaneState>

/** Clears transient interactions when scope changes within a worktree, preserving directory caches and undo state; a workspace switch closes only the inline input. */
export function useFileExplorerScopeTransition({
  displayRootPath,
  activeWorktreeId,
  paneState,
  selection,
  setBgMenuOpen
}: {
  displayRootPath: string | null
  activeWorktreeId: string | null
  paneState: Pick<PaneState, 'scrollRef'> & {
    inlineInputState: Pick<
      PaneState['inlineInputState'],
      'inlineInput' | 'dismissInlineInput' | 'clearInlineInput'
    >
    rowScrolling: Pick<PaneState['rowScrolling'], 'cancelRevealTimers'>
  }
  selection: Pick<ReturnType<typeof useFileExplorerSelection>, 'resetSelection'>
  setBgMenuOpen: (open: boolean) => void
}): void {
  const previous = useRef({ displayRootPath, activeWorktreeId })
  useLayoutEffect(() => {
    const switchedWorkspace = previous.current.activeWorktreeId !== activeWorktreeId
    const changedRoot = previous.current.displayRootPath !== displayRootPath
    previous.current = { displayRootPath, activeWorktreeId }
    if (!switchedWorkspace && !changedRoot) {
      return
    }
    const { inlineInput, clearInlineInput, dismissInlineInput } = paneState.inlineInputState
    if (switchedWorkspace) {
      // Local workspaces share one mounted explorer, so an open input must not carry into the next one.
      if (inlineInput) {
        clearInlineInput()
      }
      return
    }
    selection.resetSelection()
    if (inlineInput) {
      dismissInlineInput()
    }
    paneState.rowScrolling.cancelRevealTimers()
    setBgMenuOpen(false)
    if (paneState.scrollRef.current) {
      paneState.scrollRef.current.scrollTop = 0
    }
  }, [displayRootPath, activeWorktreeId, paneState, selection, setBgMenuOpen])
}
