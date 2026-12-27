import { useEffect } from 'react'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

export function useTerminalLinkActionDismissal({
  tabSurface,
  paneHost,
  linkAction
}: Pick<TerminalPaneGroups, 'tabSurface' | 'paneHost' | 'linkAction'>): void {
  const { isActive, isRendererVisible } = tabSurface
  const { paneLayoutRevision } = paneHost
  const { closeTerminalLinkActions } = linkAction
  useEffect(() => {
    closeTerminalLinkActions()
  }, [closeTerminalLinkActions, isActive, isRendererVisible, paneLayoutRevision])
}
