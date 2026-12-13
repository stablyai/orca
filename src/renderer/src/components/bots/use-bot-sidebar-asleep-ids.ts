import { useMemo } from 'react'
import { botPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import type { useBotPreviewFacts } from './BotCollapsedPreview'

type BotPreviewFacts = ReturnType<typeof useBotPreviewFacts>

/** Hide sleeping bots keeps the open bot, as the projects' Hide sleeping keeps the open workspace. */
export function useAsleepBotSidebarIds(
  savedFacts: BotPreviewFacts,
  activeWorkspaceId: string | null,
  homeWorkersByHostIdentity: ReadonlyMap<string, { workers: readonly { id: string }[] }>
): Set<string> {
  return useMemo(
    () =>
      new Set(
        savedFacts
          .filter(
            (fact) =>
              botPreviewSignal(fact) === null &&
              activeWorkspaceId !== folderWorkspaceKey(fact.home.id) &&
              !homeWorkersByHostIdentity
                .get(getFolderWorkspaceHostIdentity(fact.home))
                ?.workers.some((worker) => worker.id === activeWorkspaceId)
          )
          .map((fact) => botSidebarEntryKey(fact.bot))
      ),
    [savedFacts, activeWorkspaceId, homeWorkersByHostIdentity]
  )
}
