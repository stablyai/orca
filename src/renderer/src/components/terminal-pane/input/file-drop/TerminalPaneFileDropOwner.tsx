import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalPaneGroups } from '../../controller/terminal-pane-groups'
import { useLayoutEffect } from 'react'
import {
  useTerminalPaneFileDropOwner,
  type TerminalPaneFileDropOwnerArgs
} from './use-terminal-pane-file-drop-owner'

/** The pane manager creates the body container outside React. */
export function TerminalPaneFileDropOwner(args: TerminalPaneFileDropOwnerArgs): null {
  const attach = useTerminalPaneFileDropOwner(args)
  useLayoutEffect(() => {
    attach(args.pane.container)
    return () => attach(null)
  }, [attach, args.pane.container])
  return null
}

export function TerminalPaneFileDropOwners({
  tabSurface,
  paneHost,
  activeView
}: Pick<TerminalPaneGroups, 'tabSurface' | 'paneHost' | 'activeView'>): React.JSX.Element | null {
  const { isActive, isVisible, tabId, worktreeId, cwd } = tabSurface
  const { managerRef, paneTransportsRef } = paneHost
  const { managedPanes } = activeView
  if (!isActive && !isVisible) {
    return null
  }
  return (
    <>
      {managedPanes.map((pane) => (
        <TerminalPaneFileDropOwner
          key={makePaneKey(tabId, pane.leafId)}
          pane={pane}
          tabId={tabId}
          worktreeId={worktreeId}
          cwd={cwd}
          managerRef={managerRef}
          paneTransportsRef={paneTransportsRef}
        />
      ))}
    </>
  )
}
