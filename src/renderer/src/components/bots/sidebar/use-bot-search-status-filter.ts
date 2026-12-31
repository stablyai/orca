import { useMemo, useState } from 'react'
import { useLiveBotHostIds } from '@/lib/bot-host-views'
import { useShallow } from '@/store/shallow'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { botSearchStatuses, type BotSearchStatus } from '#shared/bots/sidebar/bot-search-status'
import { getFolderWorkspaceHostIdentity } from '#shared/folder-workspaces/folder-workspace-worktree'
import { useMovedGroupStatuses } from '../home-chat/bot-feed-home-status'
import {
  createRoomStatusesSelector,
  NO_ROOM_STATUSES,
  useBotHomeWorkers,
  type BotHomeWorkerInput
} from './ordering/use-bot-sidebar-arrangement'
import { useBotPreviewFacts } from './rows/BotCollapsedPreview'
import type { BotSearchEntry } from './rows/BotSearchResultRow'
import { useBotLatestStatuses } from './use-bot-latest-status'

const NO_ENTRIES: readonly BotSearchEntry[] = []
const NO_STATUS = { status: 'inactive', failed: false, workerStatuses: [] } as const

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
  const homes = useMemo<BotHomeWorkerInput[]>(
    () => read.map((entry) => ({ home: entry.home, bot: entry.kind === 'bot' ? entry.bot : null })),
    [read]
  )
  const homeWorkers = useBotHomeWorkers(homes)
  const workersByHome = useMemo(
    () =>
      new Map(
        homes.map(({ home }, index) => [getFolderWorkspaceHostIdentity(home), homeWorkers[index]!])
      ),
    [homes, homeWorkers]
  )
  const botStatuses = useBotLatestStatuses(bots, workersByHome)
  const facts = useBotPreviewFacts(bots, workersByHome)
  const [selectRoomStatuses] = useState(createRoomStatusesSelector)
  const roomStatuses = useAppStoreFieldsWhen(
    groups.length > 0,
    ['agentStatusByPaneKey', 'agentStatusEpoch'],
    useShallow((state) => selectRoomStatuses(state, groups)),
    NO_ROOM_STATUSES
  )
  const movedRoomStatuses = useMovedGroupStatuses(groups)
  const liveHostIds = useLiveBotHostIds(active)
  return useMemo(() => {
    if (!active) {
      return null
    }
    const liveHosts = new Set(liveHostIds)
    const itemsNeedYou = new Set(
      bots.flatMap(({ id }, index) => (facts[index]?.itemsNeedYou ? [id] : []))
    )
    return (entry) =>
      botSearchStatuses(
        entry.kind === 'bot'
          ? {
              ...(botStatuses.get(entry.id) ?? NO_STATUS),
              paused: entry.bot.paused,
              hostDown: !liveHosts.has(entry.bot.hostId),
              itemsNeedYou: itemsNeedYou.has(entry.id)
            }
          : {
              status: movedRoomStatuses.get(entry.id) ?? roomStatuses.get(entry.id) ?? 'inactive',
              paused: false,
              failed: false,
              hostDown: !liveHosts.has(entry.group.hostId),
              itemsNeedYou: false,
              workerStatuses:
                workersByHome.get(getFolderWorkspaceHostIdentity(entry.home))?.workerStatuses ?? []
            }
      ).some((status) => picked.has(status))
  }, [
    active,
    bots,
    facts,
    botStatuses,
    roomStatuses,
    movedRoomStatuses,
    workersByHome,
    liveHostIds,
    picked
  ])
}
