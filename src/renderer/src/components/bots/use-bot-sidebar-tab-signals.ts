import { useMemo, useState } from 'react'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  botPreviewFacts,
  botPreviewSignal,
  type BotPreviewFacts,
  type BotPreviewSignal
} from '../../../../shared/bots/bot-collapsed-preview'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import {
  rollUpBotSidebarTabSignal,
  type BotSidebarTab
} from '../../../../shared/bots/bot-sidebar-tabs'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import {
  createRoomStatusesSelector,
  NO_ROOM_STATUSES,
  type BotHomeWorkersEntry
} from './use-bot-sidebar-arrangement'

const EMPTY_STATUSES: readonly WorktreeStatus[] = []

export type BotSidebarTabMeta = {
  count: number
  signal: BotPreviewSignal
}

/** Visible entry count and rolled-up signal (attention > unread > working) for each custom tab. */
export function useBotSidebarTabSignals({
  tabs,
  arrangedEntries,
  botFacts,
  homeWorkersByHostIdentity
}: {
  tabs: readonly BotSidebarTab[]
  arrangedEntries: readonly BotSidebarEntry<Bot, BotGroup, FolderWorkspace>[]
  botFacts: readonly (BotPreviewFacts & { bot: Bot })[]
  homeWorkersByHostIdentity: ReadonlyMap<string, BotHomeWorkersEntry>
}): ReadonlyMap<string, BotSidebarTabMeta> {
  // Only subscribe to live room member statuses for group chats actually referenced by a custom tab.
  const tabbedGroups = useMemo(() => {
    if (tabs.length === 0) {
      return []
    }
    const tabbedIds = new Set<string>()
    for (const tab of tabs) {
      for (const entryKey of tab.entryKeys) {
        tabbedIds.add(entryKey)
      }
    }
    return arrangedEntries.flatMap((entry) =>
      entry.kind === 'group' && tabbedIds.has(entry.id) ? [entry] : []
    )
  }, [tabs, arrangedEntries])

  const [selectRoomStatuses] = useState(createRoomStatusesSelector)
  const roomStatuses = useAppStoreFieldsWhen(
    tabbedGroups.length > 0,
    ['agentStatusEpoch', 'agentStatusByPaneKey'],
    useShallow((state) => selectRoomStatuses(state, tabbedGroups)),
    NO_ROOM_STATUSES
  )

  const signalByEntryId = useMemo(() => {
    const signals = new Map<string, BotPreviewSignal>()
    for (const fact of botFacts) {
      signals.set(botSidebarEntryKey(fact.bot), botPreviewSignal(fact))
    }
    for (const entry of arrangedEntries) {
      if (entry.kind !== 'group') {
        continue
      }
      const workers = homeWorkersByHostIdentity.get(getFolderWorkspaceHostIdentity(entry.home))
      const workerStatuses = workers?.workerStatuses ?? EMPTY_STATUSES
      const room = roomStatuses.get(entry.id)
      const facts = botPreviewFacts({
        own: workers?.own ?? 'inactive',
        workspaces: room ? [...workerStatuses, room] : workerStatuses,
        homeUnread: entry.home.isUnread,
        paused: false
      })
      signals.set(entry.id, botPreviewSignal(facts))
    }
    return signals
  }, [arrangedEntries, botFacts, homeWorkersByHostIdentity, roomStatuses])

  return useMemo(() => {
    const meta = new Map<string, BotSidebarTabMeta>()
    if (tabs.length === 0) {
      return meta
    }
    const visibleIds = new Set(arrangedEntries.map((entry) => entry.id))
    for (const tab of tabs) {
      let count = 0
      const memberSignals: BotPreviewSignal[] = []
      for (const entryKey of tab.entryKeys) {
        if (!visibleIds.has(entryKey)) {
          continue
        }
        count += 1
        memberSignals.push(signalByEntryId.get(entryKey) ?? null)
      }
      meta.set(tab.id, {
        count,
        signal: rollUpBotSidebarTabSignal(memberSignals)
      })
    }
    return meta
  }, [tabs, arrangedEntries, signalByEntryId])
}
