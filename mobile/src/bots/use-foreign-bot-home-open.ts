import { useCallback } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import { parseForeignPairedBotHostId } from './foreign-paired-bot-host-id'
import { useOpenBotHome } from './use-open-bot-home'

/** Opens a bot row directly on its owning paired host when it was aggregated from another paired host. */
export function useForeignBotHomePress(
  item: { hostId?: ExecutionHostId; worktreeId: string; displayName: string },
  botId: string,
  fallbackPress: (previewPaneKey?: string) => void
): (previewPaneKey?: string) => void {
  const openBotHome = useOpenBotHome()
  const foreignPairedHostId = parseForeignPairedBotHostId(item.hostId)
  return useCallback(
    (previewPaneKey?: string) => {
      if (foreignPairedHostId) {
        const scope = parseWorkspaceKey(item.worktreeId)
        if (scope?.type === 'folder') {
          openBotHome(
            { pairedHostId: foreignPairedHostId, executionHost: LOCAL_EXECUTION_HOST_ID },
            { id: botId, name: item.displayName, folderWorkspaceId: scope.folderWorkspaceId },
            { paneKey: previewPaneKey }
          )
          return
        }
      }
      fallbackPress(previewPaneKey)
    },
    [foreignPairedHostId, item.worktreeId, item.displayName, botId, openBotHome, fallbackPress]
  )
}
