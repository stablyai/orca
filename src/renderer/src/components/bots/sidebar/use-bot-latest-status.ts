import { useMemo } from 'react'
import { useWorktreeActivityStatuses } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'
import { useAllBotOwnWork } from '@/lib/bot-own-work'
import { useShallow } from '@/store/shallow'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { botLatestTurnFailed, botSearchStatuses } from '#shared/bots/sidebar/bot-search-status'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { WorktreeStatus } from '#shared/worktree/row-display/worktree-status-rollup'
import { selectBotWorkspaceActivityStatus } from '../home-chat/use-bot-home-status'
import type { BotSearchEntry } from './rows/BotSearchResultRow'

type BotEntry = Extract<BotSearchEntry, { kind: 'bot' }>
const NO_FAILED: readonly string[] = []
type BotLatestStatus = { status: WorktreeStatus; failed: boolean }

/** Each bot's home status, and whether its latest turn failed, which that status leaves out. */
export function useBotLatestStatuses(
  bots: readonly BotEntry[]
): ReadonlyMap<string, BotLatestStatus> {
  const homeIds = useMemo(() => bots.map(({ home }) => folderWorkspaceKey(home.id)), [bots])
  const statuses = useWorktreeActivityStatuses(homeIds, selectBotWorkspaceActivityStatus)
  const ownWork = useAllBotOwnWork(bots.length > 0)
  const failedIds = useAppStoreFieldsWhen(
    bots.length > 0,
    ['agentStatusByPaneKey'],
    useShallow((state) =>
      bots.flatMap(({ id, bot, home }) => {
        const chat = bot.chatSessionId
          ? state.agentStatusByPaneKey.get(chatPaneKey(bot.chatSessionId))
          : undefined
        const others = [
          ...(home.externalConversations ?? []),
          ...(ownWork.get(bot.hostId)?.[bot.id]?.chats ?? [])
        ].flatMap(({ paneKey }) => state.agentStatusByPaneKey.get(paneKey) ?? [])
        return botLatestTurnFailed(chat, others, bot.chatStartedAt) ? [id] : []
      })
    ),
    NO_FAILED
  )
  return useMemo(() => {
    const failed = new Set(failedIds)
    return new Map(
      bots.map(({ id }, index) => [
        id,
        { status: statuses.get(homeIds[index]!) ?? 'inactive', failed: failed.has(id) }
      ])
    )
  }, [bots, homeIds, statuses, failedIds])
}

/** Whether a bot's row says Failed, with none of its workers busy and nothing waiting on the owner. */
export function restsOnFailedTurn(
  fact: { bot: { paused: boolean }; hostDown: unknown; itemsNeedYou: boolean },
  latest: BotLatestStatus | undefined,
  workerStatuses: readonly WorktreeStatus[] = []
): boolean {
  if (!latest?.failed || fact.itemsNeedYou) {
    return false
  }
  const shown = botSearchStatuses({
    ...latest,
    paused: fact.bot.paused,
    hostDown: Boolean(fact.hostDown)
  })
  return (
    shown.includes('failed') &&
    !workerStatuses.some((s) => s === 'permission' || s === 'working' || s === 'monitoring')
  )
}
