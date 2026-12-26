import { useCallback } from 'react'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

export function useTerminalSessionSaveRecovery({
  errors,
  storeActions
}: Pick<TerminalPaneGroups, 'errors' | 'storeActions'>) {
  const { setSessionStateSaveFailureMessage } = errors
  const { openSpacePage, refreshWorkspaceSpace } = storeActions
  const openDiskSpaceAnalyzer = useCallback(() => {
    setSessionStateSaveFailureMessage(null)
    openSpacePage()
    void refreshWorkspaceSpace().catch((error: unknown) => {
      console.warn('Failed to refresh Space Analyzer after terminal session save failure:', error)
    })
  }, [openSpacePage, refreshWorkspaceSpace, setSessionStateSaveFailureMessage])
  return { openDiskSpaceAnalyzer }
}
