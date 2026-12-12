import { useMemo } from 'react'
import { useAppStore } from '@/store'
import {
  ROOT_PROJECT_GROUP_HEADER_BUCKET,
  type ProjectGroupHeaderDragItem
} from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import type { BotPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import {
  nestBotSidebarEntries,
  type NestedBotSidebarEntries
} from '../../../../shared/bots/bot-sidebar-placement'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'

type E = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>

/** The arranged rows as the owner placed them: hidden bots out, helpers under their main bot. The
 *  open bot (or the one owning the open worker) and any bot that needs its owner list even hidden or folded. Only top-level rows drag. */
export function useBotSidebarNesting(
  arranged: readonly E[],
  activeWorkspaceId: string | null,
  sortSignals: ReadonlyMap<string, BotPreviewSignal>,
  homeWorkersByHostIdentity: ReadonlyMap<string, { workers: readonly { id: string }[] }>
): NestedBotSidebarEntries<E> & {
  topLevelIndex: ReadonlyMap<string, number>
  botIdsByBucket: ReadonlyMap<string, string[]>
  dragItemById: ReadonlyMap<string, ProjectGroupHeaderDragItem>
} {
  const placements = useAppStore((s) => s.botSidebarPlacements)
  const showHidden = useAppStore((s) => s.botSidebarView.showHiddenBots)
  return useMemo(() => {
    const kept = new Set(
      arranged
        .filter(
          (entry) =>
            activeWorkspaceId === folderWorkspaceKey(entry.home.id) ||
            homeWorkersByHostIdentity
              .get(getFolderWorkspaceHostIdentity(entry.home))
              ?.workers.some((worker) => worker.id === activeWorkspaceId) === true ||
            sortSignals.get(entry.id) === 'attention'
        )
        .map(({ id }) => id)
    )
    const nested = nestBotSidebarEntries(arranged, placements, {
      showHidden,
      keep: (id) => kept.has(id)
    })
    const topLevelIds = nested.entries.flatMap(({ id }) => (nested.parentOf.has(id) ? [] : [id]))
    return {
      ...nested,
      topLevelIndex: new Map(topLevelIds.map((id, index) => [id, index])),
      botIdsByBucket: new Map([[ROOT_PROJECT_GROUP_HEADER_BUCKET, topLevelIds]]),
      // An entry never placed takes no order, so the first drop writes one for every entry.
      dragItemById: new Map<string, ProjectGroupHeaderDragItem>(
        nested.entries.map((entry) => [
          entry.id,
          {
            parentGroupId: null,
            tabOrder: (entry.kind === 'bot' ? entry.bot : entry.group).sidebarOrder ?? -1
          }
        ])
      )
    }
  }, [arranged, placements, showHidden, activeWorkspaceId, sortSignals, homeWorkersByHostIdentity])
}
