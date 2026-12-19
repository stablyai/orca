import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { canHidePoppedOut } from '@/lib/workspace/ownership/window-ownership-client'
import { useOrderHeldWhileEngaged } from '@/components/sidebar/worktree-list/listing/use-order-hold'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotPreviewFacts } from '../../../../shared/bots/bot-collapsed-preview'
import { filterBotSidebarEntriesForHostsAndSharing } from '../../../../shared/bots/bot-sidebar-host-filter'
import {
  buildBotSidebarSquadRows,
  type BotSidebarSquadDisplayRow
} from '../../../../shared/bots/bot-squad-layout'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  useSharedBotHostCheck,
  type BotSidebarActivityOf,
  type DesktopBotSidebarEntry
} from './use-bot-sidebar-arrangement'

export type DesktopBotSidebarDisplayRow = BotSidebarSquadDisplayRow<Bot, BotGroup, FolderWorkspace>

/** Arranges bots, group chats, and squads into the virtualized flat sidebar row list. */
export function useBotSidebarSquadRows(
  entries: readonly DesktopBotSidebarEntry[],
  factsByBotKey: ReadonlyMap<string, BotPreviewFacts>,
  activityOf: BotSidebarActivityOf,
  poppedOutIds?: ReadonlySet<string>,
  windowScoped = false
): DesktopBotSidebarDisplayRow[] {
  const view = useAppStoreKey('botSidebarView')
  const { anyShared, isShared } = useSharedBotHostCheck()
  const visibleHostIds = useAppStoreKey('botsVisibleHostIds')
  const squads = useAppStoreKey('botSquads')
  const squadFolds = useAppStoreKey('botSquadFolds')
  const hidePoppedOut = view.hidePoppedOutBots && canHidePoppedOut()
  const rankedRows = useMemo(() => {
    if (windowScoped) {
      return []
    }
    const hostEntries = filterBotSidebarEntriesForHostsAndSharing(
      entries,
      visibleHostIds,
      view,
      isShared
    )
    return buildBotSidebarSquadRows({
      entries: hidePoppedOut
        ? hostEntries.filter((entry) => !poppedOutIds?.has(entry.id))
        : hostEntries,
      squads,
      view,
      activityOf,
      factsOf: (entry) => (entry.kind === 'bot' ? (factsByBotKey.get(entry.id) ?? null) : null),
      isFolded: (squadId) => squadFolds[squadId] === 'folded',
      // A filter that can empty a Squad hides its header; with no such filter an empty Squad stays.
      hideEmptySquads:
        hidePoppedOut ||
        visibleHostIds !== null ||
        view.hideSleepingBots ||
        (anyShared && view.hideSharedBots)
    })
  }, [
    entries,
    visibleHostIds,
    windowScoped,
    hidePoppedOut,
    poppedOutIds,
    anyShared,
    isShared,
    squads,
    squadFolds,
    view,
    factsByBotKey,
    activityOf
  ])

  const topLevelIds = useMemo(
    () => rankedRows.filter((row) => row.depth === 0).map((row) => row.id),
    [rankedRows]
  )
  const memberHoldKeys = useMemo(
    () =>
      rankedRows.flatMap((row) =>
        row.kind !== 'squad' && row.depth === 1 ? [`${row.squadId}:${row.id}`] : []
      ),
    [rankedRows]
  )
  const shownTopIds = useOrderHeldWhileEngaged(topLevelIds, view.sortBy, 'bots')
  const shownMemberKeys = useOrderHeldWhileEngaged(memberHoldKeys, view.sortBy, 'bots')

  return useMemo(() => {
    const topById = new Map<string, DesktopBotSidebarDisplayRow>()
    const childrenBySquadId = new Map<string, DesktopBotSidebarDisplayRow[]>()
    const memberKeyOrder = new Map(shownMemberKeys.map((key, index) => [key, index]))
    for (const row of rankedRows) {
      if (row.depth === 0) {
        topById.set(row.id, row)
      } else if (row.squadId) {
        const list = childrenBySquadId.get(row.squadId) ?? []
        list.push(row)
        childrenBySquadId.set(row.squadId, list)
      }
    }
    const ordered: DesktopBotSidebarDisplayRow[] = []
    for (const id of shownTopIds) {
      const top = topById.get(id)
      if (!top) {
        continue
      }
      ordered.push(top)
      if (top.kind === 'squad') {
        const children = childrenBySquadId.get(top.squad.id)
        if (children) {
          children.sort(
            (a, b) =>
              (memberKeyOrder.get(`${top.squad.id}:${a.id}`) ?? 0) -
              (memberKeyOrder.get(`${top.squad.id}:${b.id}`) ?? 0)
          )
          ordered.push(...children)
        }
      }
    }
    return ordered
  }, [rankedRows, shownTopIds, shownMemberKeys])
}
