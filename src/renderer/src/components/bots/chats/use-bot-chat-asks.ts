import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { normalizeExecutionHostId } from '#shared/execution-host/execution-host'
import type { Bot } from '#shared/bot-types'
import { chatFoldSummary, type BotChatTreeWorker } from '#shared/bots/chat-tree/bot-chat-tree'
import type { BotOthersWorkScope } from '#shared/bots/sharing/bot-others-work'
import type { BotSidebarChatView } from '#shared/bots/sidebar/bot-sidebar-tree'
import { useBotChatLabel } from './BotChatOriginIcon'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { needsYouLabel } from '../needs-you/needs-you-label'
import { botChatTrailingText } from '../chat-tree/BotChatRowControls'

/** What of a listed chat waits on this reader, with the row's words around it. Other people's chats
 *  and workers are listed, but wait on them. */
export function useBotChatAsks(
  bot: Bot,
  { chat, trailing }: Pick<BotSidebarChatView<unknown>, 'chat' | 'trailing'>,
  title: string,
  /** Read once for the bot's whole list. */
  others: BotOthersWorkScope | null
): {
  waiting: number
  running: number
  /** Beside the badge: the time, or what runs. */
  beside: string | null
  /** The whole row, saying what waits once. */
  label: string
} {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const counts = trailing?.kind === 'summary' ? trailing.counts : null
  let waiting = 0
  if (others) {
    const waits = chat.running.filter(({ state }) => state === 'needs-you')
    const isTheirs = ({ paneKey, dispatchId, worktreeId, hostId }: BotChatTreeWorker): boolean =>
      (paneKey !== undefined && others.hasPane(paneKey)) ||
      (dispatchId !== undefined && others.hasDispatch(dispatchId)) ||
      (worktreeId !== undefined &&
        others.hasWorkspace(worktreeId, normalizeExecutionHostId(hostId) ?? undefined, bot.hostId))
    // Unfolded, a worker's workspace row says it waits; one in the bot's own home has no such row.
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    const workers = counts
      ? counts.waiting - waits.filter(isTheirs).length
      : waits.filter((worker) => (worker.worktreeId ?? home) === home && !isTheirs(worker)).length
    const asks = chat.live === 'needs-you' && !others.hasChat(chat.chatId)
    const itemAsks = chat.itemNeedsYou === true && !others.hasChat(chat.chatId)
    waiting = Number(asks) + Number(itemAsks) + Math.max(0, workers)
  }
  // The badge says what waits, which leaves the time when nothing runs.
  const time = chat.lastActiveAt > 0 ? ({ kind: 'time', at: chat.lastActiveAt } as const) : null
  const beside = useNowSnapshot(60_000, (now) =>
    counts?.running
      ? chatFoldSummary(t, { waiting: 0, running: counts.running })
      : botChatTrailingText(t, counts ? time : trailing, intlLocale, now)
  )
  const name = useBotChatLabel(chat, title, {
    omitWaiting: waiting > 0 || chat.live === 'needs-you'
  })
  const label = [name, waiting ? needsYouLabel(t, waiting) : null, beside]
    .filter(Boolean)
    .join(' · ')
  return { waiting, running: counts?.running ?? 0, beside, label }
}
