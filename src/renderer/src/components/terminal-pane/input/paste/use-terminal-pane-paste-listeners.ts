import { useEffect } from 'react'
import { createTerminalPanePasteExecution } from './terminal-pane-paste-execution'
import { registerTerminalPanePasteListeners } from './terminal-pane-paste-listeners'
import type { TerminalPaneGroups } from '../../controller/terminal-pane-groups'

export function useTerminalPanePasteListeners({
  tabSurface,
  paneHost,
  errors,
  config,
  mount
}: Pick<TerminalPaneGroups, 'tabSurface' | 'paneHost' | 'errors' | 'config' | 'mount'>): void {
  const { isActive, tabId, worktreeId } = tabSurface
  const { containerRef } = paneHost
  const { forceBracketedMultilineTextPaste, keybindings } = config
  const { terminalManager } = mount

  useEffect(() => {
    if (!isActive || !terminalManager) {
      return
    }
    const container = containerRef.current
    if (!container) {
      return
    }
    const isMac = navigator.userAgent.includes('Mac')
    const shortcutPlatform: NodeJS.Platform = isMac
      ? 'darwin'
      : navigator.userAgent.includes('Windows')
        ? 'win32'
        : 'linux'
    const execution = createTerminalPanePasteExecution(
      { tabSurface, paneHost, errors, config },
      shortcutPlatform
    )
    return registerTerminalPanePasteListeners({
      tabSurface,
      paneHost,
      errors,
      config,
      container,
      execution,
      isMac,
      shortcutPlatform
    })
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Preserve the pre-split dependency contract.
  }, [terminalManager, isActive, worktreeId, keybindings, forceBracketedMultilineTextPaste, tabId])
}
