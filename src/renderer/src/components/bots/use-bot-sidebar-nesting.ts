import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { ROOT_PROJECT_GROUP_HEADER_BUCKET } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import type { BotPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import {
  nestBotSidebarEntries,
  type BotSidebarPlacements,
  type NestedBotSidebarEntries
} from '../../../../shared/bots/bot-sidebar-placement'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

const NO_PLACEMENTS: BotSidebarPlacements = {}

/** The arranged rows as the owner placed them: hidden bots out, helpers under their main bot. The
 *  open bot and any bot that needs its owner list even hidden or folded. Only top-level rows drag. */
export function useBotSidebarNesting<
  E extends { id: string; kind: 'bot' | 'group'; home: { id: string } }
>(
  arranged: readonly E[],
  activeWorkspaceId: string | null,
  sortSignals: ReadonlyMap<string, BotPreviewSignal>,
  /** A bot-tab window lists its claimed bots flat, whatever this device placed. */
  options?: { readonly ignorePlacements?: boolean }
): NestedBotSidebarEntries<E> & {
  topLevelIndex: ReadonlyMap<string, number>
  botIdsByBucket: ReadonlyMap<string, string[]>
} {
  const ignorePlacements = options?.ignorePlacements === true
  const savedPlacements = useAppStore((s) => s.botSidebarPlacements)
  const placements = ignorePlacements ? NO_PLACEMENTS : savedPlacements
  const showHidden = useAppStore((s) => s.botSidebarView.showHiddenBots)
  return useMemo(() => {
    const kept = new Set(
      arranged
        .filter(
          (entry) =>
            activeWorkspaceId === folderWorkspaceKey(entry.home.id) ||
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
      botIdsByBucket: new Map([[ROOT_PROJECT_GROUP_HEADER_BUCKET, topLevelIds]])
    }
  }, [arranged, placements, showHidden, activeWorkspaceId, sortSignals])
}
