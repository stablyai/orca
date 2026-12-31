import { useCallback, useMemo } from 'react'
import {
  selectWorktreeTitleActivityStatus,
  type WorktreeActivityInputs
} from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { useWorktreeActivityStatuses } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'
import { useAllBotOthersWorkPaneKeys, useAllBotOwnWork } from '@/lib/bot-own-work'
import { selectLiveAgentStatusEntriesForWorktree } from '@/lib/workspace/activity/worktree-agent-row-selectors'
import { useWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useShallow } from '@/store/shallow'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { readersWorktreeStatus } from '#shared/bots/sharing/bot-others-work'
import { rankBotHomeStatus } from '#shared/bots/sidebar/bot-row-status'
import { botLatestTurn } from '#shared/bots/sidebar/bot-search-status'
import { getFolderWorkspaceHostIdentity } from '#shared/folder-workspaces/folder-workspace-worktree'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { WorktreeStatus } from '#shared/worktree/row-display/worktree-status-rollup'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { botHomeFeedKey, useUnownedBotHomeFeed } from '../home-chat/bot-feed-home-status'
import { homeFeedTurns, sameHomeFeedTurns } from '../home-chat/bot-feed-home-status-projection'
import { selectBotWorkspaceActivityStatus } from '../home-chat/use-bot-home-status'
import type { BotHomeWorkersEntry } from './ordering/use-bot-sidebar-arrangement'
import type { BotSearchEntry } from './rows/BotSearchResultRow'

type BotEntry = Extract<BotSearchEntry, { kind: 'bot' }>
type TurnMark = 'failed' | 'failedRunning' | null
const NO_MARKS: readonly TurnMark[] = []
const NO_WORKERS: ReadonlyMap<string, BotHomeWorkersEntry> = new Map()
type BotLatestStatus = {
  status: WorktreeStatus
  failed: boolean
  workerStatuses: readonly WorktreeStatus[]
}

/** Each bot's home status, whether its latest turn failed, which that status leaves out, and its
 *  workers' statuses from `homeWorkers` (by host identity). */
export function useBotLatestStatuses(
  bots: readonly BotEntry[],
  homeWorkers: ReadonlyMap<string, BotHomeWorkersEntry> = NO_WORKERS
): ReadonlyMap<string, BotLatestStatus> {
  const others = useAllBotOthersWorkPaneKeys()
  const homeIds = useMemo(() => bots.map(({ home }) => folderWorkspaceKey(home.id)), [bots])
  const readHome = useCallback(
    (state: WorktreeActivityInputs, id: string): WorktreeStatus =>
      (others.size > 0
        ? readersWorktreeStatus(
            selectLiveAgentStatusEntriesForWorktree(state, id),
            { hasPane: (paneKey) => others.has(paneKey) },
            selectWorktreeTitleActivityStatus(state, id)
          )
        : null) ?? selectBotWorkspaceActivityStatus(state, id),
    [others]
  )
  const statuses = useWorktreeActivityStatuses(homeIds, readHome)
  // A home another window holds has its rows in that window's store.
  const readFeed = useCallback(
    (entries: readonly AgentStatusEntry[]) =>
      homeFeedTurns(entries.filter(({ paneKey }) => !others.has(paneKey))),
    [others]
  )
  const feeds = useUnownedBotHomeFeed(
    bots,
    useWindowOwnershipSnapshot(),
    readFeed,
    sameHomeFeedTurns
  )
  const workerIds = useMemo(
    () =>
      bots.flatMap(({ home }) =>
        (homeWorkers.get(getFolderWorkspaceHostIdentity(home))?.workers ?? []).map(({ id }) => id)
      ),
    [bots, homeWorkers]
  )
  // A worker's own status is failed while another of its agents still works.
  const liveWorkers = useWorktreeActivityStatuses(workerIds, selectBotWorkspaceActivityStatus)
  const ownWork = useAllBotOwnWork(bots.length > 0)
  const marks = useAppStoreFieldsWhen(
    bots.length > 0,
    ['agentStatusByPaneKey'],
    useShallow((state) =>
      bots.map(({ bot, home }, index): TurnMark => {
        const feed = feeds.get(botHomeFeedKey(bot.hostId, homeIds[index]!))
        const rowOf = (paneKey: string) =>
          state.agentStatusByPaneKey.get(paneKey) ?? feed?.turns.get(paneKey)
        const chat = bot.chatSessionId ? rowOf(chatPaneKey(bot.chatSessionId)) : undefined
        const turns = [
          ...(home.externalConversations ?? []),
          ...(ownWork.get(bot.hostId)?.[bot.id]?.chats ?? [])
        ].flatMap(({ paneKey }) => (others.has(paneKey) ? [] : (rowOf(paneKey) ?? [])))
        const { failed, running } = botLatestTurn(chat, turns, bot.chatStartedAt)
        return failed ? (running ? 'failedRunning' : 'failed') : null
      })
    ),
    NO_MARKS
  )
  return useMemo(
    () =>
      new Map(
        bots.map(({ id, bot, home }, index) => {
          const homeId = homeIds[index]!
          const local = statuses.get(homeId) ?? 'inactive'
          const feed = feeds.get(botHomeFeedKey(bot.hostId, homeId))
          const status = feed ? rankBotHomeStatus(local, feed.activity) : local
          const entry = homeWorkers.get(getFolderWorkspaceHostIdentity(home))
          const mark = marks[index]
          return [
            id,
            {
              status: mark === 'failedRunning' && status !== 'permission' ? 'working' : status,
              failed: Boolean(mark),
              workerStatuses: entry
                ? [
                    ...entry.workerStatuses,
                    ...entry.workers.flatMap((worker, at) =>
                      entry.workerStatuses[at] === 'failed'
                        ? (liveWorkers.get(worker.id) ?? [])
                        : []
                    )
                  ]
                : []
            }
          ]
        })
      ),
    [bots, homeIds, statuses, feeds, homeWorkers, liveWorkers, marks]
  )
}
