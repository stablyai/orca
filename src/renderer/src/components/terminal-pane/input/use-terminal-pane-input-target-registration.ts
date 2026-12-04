import { useLayoutEffect } from 'react'
import { registerTerminalPaneInputTarget } from './terminal-pane-input-target-registry'
import type { TerminalPaneInputTarget } from './terminal-pane-input-target-registry'

export function useTerminalPaneInputTargetRegistration(target: TerminalPaneInputTarget): void {
  const { tabId, worktreeId, cwd, activePaneIsChatLeaf, managerRef, paneTransportsRef } = target
  useLayoutEffect(
    () =>
      registerTerminalPaneInputTarget({
        tabId,
        worktreeId,
        cwd,
        activePaneIsChatLeaf,
        managerRef,
        paneTransportsRef
      }),
    [activePaneIsChatLeaf, cwd, managerRef, paneTransportsRef, tabId, worktreeId]
  )
}
