import { useMemo } from 'react'
import { botPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import type { useBotPreviewFacts } from './BotCollapsedPreview'

/** Hide sleeping bots keeps the open bot and any popped-out bot (it is open in another window, §4.1). */
export function useBotSidebarAsleepIds(
  facts: ReturnType<typeof useBotPreviewFacts>,
  homeWorkersByHostIdentity: Parameters<typeof useBotPreviewFacts>[1],
  poppedOutEntryKeys: ReadonlySet<string>,
  activeWorkspaceId: string | null,
  activeBotMatchWorkspaceId: string | null
): Set<string> {
  return useMemo(
    () =>
      new Set(
        facts
          .filter(
            (fact) =>
              botPreviewSignal(fact) === null &&
              !poppedOutEntryKeys.has(botSidebarEntryKey(fact.bot)) &&
              activeBotMatchWorkspaceId !== folderWorkspaceKey(fact.home.id) &&
              !homeWorkersByHostIdentity
                .get(getFolderWorkspaceHostIdentity(fact.home))
                ?.workers.some((worker) => worker.id === activeWorkspaceId)
          )
          .map((fact) => botSidebarEntryKey(fact.bot))
      ),
    [
      facts,
      poppedOutEntryKeys,
      activeWorkspaceId,
      activeBotMatchWorkspaceId,
      homeWorkersByHostIdentity
    ]
  )
}
