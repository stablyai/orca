import { useMemo, useState } from 'react'
import { useLiveBotHostIds } from '@/lib/bot-host-views'
import { useShallow } from '@/store/shallow'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { botSearchStatuses, type BotSearchStatus } from '#shared/bots/sidebar/bot-search-status'
import {
  createRoomStatusesSelector,
  NO_ROOM_STATUSES
} from './ordering/use-bot-sidebar-arrangement'
import type { BotSearchEntry } from './rows/BotSearchResultRow'
import { useBotLatestStatuses } from './use-bot-latest-status'

const NO_ENTRIES: readonly BotSearchEntry[] = []
const NO_STATUS = { status: 'inactive', failed: false } as const

/** Whether an entry has one of the picked statuses, read live; null while none is picked. */
export function useBotSearchStatusFilter(
  entries: readonly BotSearchEntry[],
  picked: ReadonlySet<BotSearchStatus>
): ((entry: BotSearchEntry) => boolean) | null {
  const active = picked.size > 0
  const read = active ? entries : NO_ENTRIES
  const bots = useMemo(() => read.flatMap((entry) => (entry.kind === 'bot' ? [entry] : [])), [read])
  const groups = useMemo(
    () => read.flatMap((entry) => (entry.kind === 'group' ? [entry] : [])),
    [read]
  )
  const botStatuses = useBotLatestStatuses(bots)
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
              ...(botStatuses.get(entry.id) ?? NO_STATUS),
              paused: entry.bot.paused,
              hostDown: !liveHosts.has(entry.bot.hostId)
            }
          : {
              status: roomStatuses.get(entry.id) ?? 'inactive',
              paused: false,
              failed: false,
              hostDown: !liveHosts.has(entry.group.hostId)
            }
      ).some((status) => picked.has(status))
  }, [active, botStatuses, roomStatuses, liveHostIds, picked])
}
