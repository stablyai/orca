import { usePaneTitleRenameActions } from '../titles/use-pane-title-rename-actions'
import { useCallback, useEffect } from 'react'
import { useTerminalPaneContextMenu } from '../context-menu/use-terminal-pane-context-menu'
import type { TerminalPaneGroups } from './terminal-pane-groups'
import { useTerminalQuickCommandHosts } from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'
import { useVisibleTerminalQuickCommandHosts } from '@/lib/terminal/quick-commands/use-visible-terminal-quick-command-hosts'

export function useTerminalPaneContextActions({
  tabSurface,
  paneHost,
  expansion,
  dialogs,
  errors,
  titles,
  rename,
  config,
  quickCommands,
  persistence,
  titleActions,
  expandActions,
  closeActions
}: Pick<
  TerminalPaneGroups,
  | 'tabSurface'
  | 'paneHost'
  | 'expansion'
  | 'dialogs'
  | 'errors'
  | 'titles'
  | 'rename'
  | 'config'
  | 'quickCommands'
  | 'persistence'
  | 'titleActions'
  | 'expandActions'
  | 'closeActions'
>) {
  const { cwd, tabId, worktreeId } = tabSurface
  const { containerRef, managerRef, paneCwdRef, paneTransportsRef } = paneHost
  const { expandedPaneIdRef } = expansion
  const { setAgentSessionContinuation, setAgentSessionFork } = dialogs
  const { setTerminalError } = errors
  const { forceBracketedMultilineTextPaste, rightClickToPaste } = config
  const { quickCommandGroupId, quickCommandRepoId } = quickCommands
  const { clearPaneScrollback } = persistence
  const { toggleExpandPane } = expandActions
  const { handleRequestClosePane } = closeActions
  const { handleRenameSubmit, handleRenameCancel, handleRenameBlur, handleRemoveTitle } =
    usePaneTitleRenameActions({ titles, rename, titleActions, tabSurface })

  const contextMenu = useTerminalPaneContextMenu({
    tabId,
    managerRef,
    paneTransportsRef,
    paneCwdRef,
    containerRef,
    worktreeId,
    groupId: quickCommandGroupId,
    fallbackCwd: cwd ?? '',
    toggleExpandPane,
    expandedPaneIdRef,
    onRequestClosePane: handleRequestClosePane,
    onClearPaneScrollback: clearPaneScrollback,
    onPasteError: setTerminalError,
    onAgentSessionForkReady: setAgentSessionFork,
    onAgentSessionContinuationReady: setAgentSessionContinuation,
    forceBracketedMultilineTextPaste,
    rightClickToPaste
  })
  const {
    executionHostId: quickCommandExecutionHostId,
    hosts: quickCommandHosts,
    refreshRemoteHost: refreshQuickCommandRemoteHost,
    remoteHostLoadFailed: quickCommandHostLoadFailed,
    remoteHostPending: quickCommandHostOwnershipPending
  } = useTerminalQuickCommandHosts(worktreeId, contextMenu.open)
  const visibleQuickCommandHosts = useVisibleTerminalQuickCommandHosts(
    quickCommandHosts,
    quickCommandExecutionHostId,
    quickCommandRepoId
  )
  useEffect(() => {
    if (contextMenu.open) {
      refreshQuickCommandRemoteHost()
    }
  }, [contextMenu.open, refreshQuickCommandRemoteHost])
  const getContextMenuLeafId = useCallback((): string | null => {
    const paneId = contextMenu.menuPaneId
    const manager = managerRef.current
    if (!manager) {
      return null
    }
    if (paneId !== null) {
      return manager.getPanes().find((pane) => pane.id === paneId)?.leafId ?? null
    }
    return manager.getActivePane()?.leafId ?? null
  }, [contextMenu.menuPaneId, managerRef])
  const contextMenuLeafId = getContextMenuLeafId()

  return {
    renameActions: {
      handleRenameSubmit,
      handleRenameCancel,
      handleRenameBlur,
      handleRemoveTitle
    },
    paneMenu: {
      contextMenu,
      quickCommandHostLoadFailed,
      quickCommandHostOwnershipPending,
      visibleQuickCommandHosts,
      getContextMenuLeafId,
      contextMenuLeafId
    }
  }
}
