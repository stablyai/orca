import { useMemo, useState } from 'react'
import { useWorktreeActivityStatuses } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'
import { useLiveBotHostIds } from '@/lib/bot-host-views'
import { useShallow } from '@/store/shallow'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { botSearchStatuses, type BotSearchStatus } from '#shared/bots/sidebar/bot-search-status'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { selectBotWorkspaceActivityStatus } from '../home-chat/use-bot-home-status'
import {
  createRoomStatusesSelector,
  NO_ROOM_STATUSES
} from './ordering/use-bot-sidebar-arrangement'
import type { BotSearchEntry } from './rows/BotSearchResultRow'

const NO_ENTRIES: readonly BotSearchEntry[] = []

/** Whether an entry has one of the picked statuses, read live; null while none is picked. */
export function useBotSearchStatusFilter(
  entries: readonly BotSearchEntry[],
  picked: ReadonlySet<BotSearchStatus>
): ((entry: BotSearchEntry) => boolean) | null {
  const active = picked.size > 0
  const read = active ? entries : NO_ENTRIES
  const homeIds = useMemo(
    () =>
      read.flatMap((entry) => (entry.kind === 'bot' ? [folderWorkspaceKey(entry.home.id)] : [])),
    [read]
  )
  const groups = useMemo(
    () => read.flatMap((entry) => (entry.kind === 'group' ? [entry] : [])),
    [read]
  )
  const homeStatuses = useWorktreeActivityStatuses(homeIds, selectBotWorkspaceActivityStatus)
  const [selectRoomStatuses] = useState(createRoomStatusesSelector)
  const roomStatuses = useAppStoreFieldsWhen(
    groups.length > 0,
    ['agentStatusByPaneKey', 'agentStatusEpoch'],
    useShallow((state) => selectRoomStatuses(state, groups)),
    NO_ROOM_STATUSES
  )
  const liveHostIds = useLiveBotHostIds(active)
  return useMemo(() => {
    if (!active) {
      return null
    }
    const liveHosts = new Set(liveHostIds)
    return (entry) =>
      botSearchStatuses(
        entry.kind === 'bot'
          ? {
              status: homeStatuses.get(folderWorkspaceKey(entry.home.id)) ?? 'inactive',
              paused: entry.bot.paused,
              hostDown: !liveHosts.has(entry.bot.hostId)
            }
          : {
              status: roomStatuses.get(entry.id) ?? 'inactive',
              paused: false,
              hostDown: !liveHosts.has(entry.group.hostId)
            }
      ).some((status) => picked.has(status))
  }, [active, homeStatuses, roomStatuses, liveHostIds, picked])
}
