import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ROOT_PROJECT_GROUP_HEADER_BUCKET } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import type { BotPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import {
  nestBotSidebarEntries,
  type BotSidebarPlacements,
  type NestedBotSidebarEntries
} from '../../../../shared/bots/bot-sidebar-placement'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { useBotSidebarArrangement, type BotHomeWorkersEntry } from './use-bot-sidebar-arrangement'

type E = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>

const NO_PLACEMENTS: BotSidebarPlacements = {}

/** The arranged rows as the owner placed them: hidden bots out, helpers under their main bot. The
 *  open bot (or the one owning the open worker) and any bot that needs its owner list even hidden or folded. Only top-level rows drag. */
export function useBotSidebarNesting(
  arranged: readonly E[],
  activeWorkspaceId: string | null,
  sortSignals: ReadonlyMap<string, BotPreviewSignal>,
  homeWorkersByHostIdentity: ReadonlyMap<string, { workers: readonly { id: string }[] }>,
  /** A bot-tab window lists its claimed bots flat, whatever this device placed. */
  options?: { readonly ignorePlacements?: boolean }
): NestedBotSidebarEntries<E> & {
  botIdsByBucket: ReadonlyMap<string, string[]>
} {
  const ignorePlacements = options?.ignorePlacements === true
  const savedPlacements = useAppStoreKey('botSidebarPlacements')
  const placements = ignorePlacements ? NO_PLACEMENTS : savedPlacements
  const showHidden = useAppStoreKey('botSidebarView', (view) => view.showHiddenBots)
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
      botIdsByBucket: new Map([[ROOT_PROJECT_GROUP_HEADER_BUCKET, topLevelIds]])
    }
  }, [arranged, placements, showHidden, activeWorkspaceId, sortSignals, homeWorkersByHostIdentity])
}

/** The arranged rows (what search reads) and the rows as listed after this device's placements. */
export function useBotSidebarPlacedRows(args: {
  savedEntries: readonly E[]
  savedHomeWorkers: readonly BotHomeWorkersEntry[]
  asleepIds: ReadonlySet<string>
  sortSignals: ReadonlyMap<string, BotPreviewSignal>
  poppedOutEntryKeys: ReadonlySet<string>
  activeWorkspaceId: string | null
  homeWorkersByHostIdentity: ReadonlyMap<string, { workers: readonly { id: string }[] }>
  /** A bot-tab window ignores inherited filters and placements. */
  tabScoped: boolean
}): { arranged: E[]; nested: ReturnType<typeof useBotSidebarNesting> } {
  const arranged = useBotSidebarArrangement(
    args.savedEntries,
    args.savedHomeWorkers,
    args.asleepIds,
    args.sortSignals,
    args.poppedOutEntryKeys,
    { ignoreFilters: args.tabScoped }
  )
  const nested = useBotSidebarNesting(
    arranged,
    args.activeWorkspaceId,
    args.sortSignals,
    args.homeWorkersByHostIdentity,
    { ignorePlacements: args.tabScoped }
  )
  return { arranged, nested }
}
