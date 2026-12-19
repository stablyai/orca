// What a bot has running right now, one card each: its Home chat replying, its running workers, its
// automation runs and outside threads still going, and its side chats replying. Anything waiting on
// the owner is left to the Needs you cards above.
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { useNow } from '@/lib/window-activity/use-now'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import type {
  BotActivity,
  BotActivityOrigin,
  BotSessionActivityRow
} from '../../../../shared/bots/bot-activity-model'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { formatBotItemNumber, type BotItem } from '../../../../shared/bots/bot-items'
import { botActivityRowWaitsOnOwner } from '../../../../shared/bots/bot-now'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { formatNativeChatDuration } from '../../../../shared/native-chat/transcript/turns/native-chat-duration'
import { openBotAutomation } from '../bots/bot-automation-open'
import { openBotSession } from '../bots/bot-session-open'
import { botWorkerRowOpener } from '../bots/bot-worker-open'
import { BotViewBranch, BotViewCard } from './BotViewCard'
import { useBotViewSessionOpener } from './bot-view-selection'

function originText(origin: BotActivityOrigin, t: Translate): string {
  switch (origin.kind) {
    case 'chat':
      return t('components.botView.startedInChat', 'Started in its chat')
    case 'thread':
      return t('components.botView.startedInThread', 'Started in a {{source}} thread', {
        source: origin.source
      })
    case 'automation':
      return t('bots.activity.startedIn', 'Started in {{name}}', { name: origin.name })
    case 'session':
      return t('bots.activity.startedIn', 'Started in {{name}}', { name: origin.label })
  }
}

function stillGoing(row: BotSessionActivityRow): boolean {
  return !botActivityRowWaitsOnOwner(row.dot)
}

/** How long it has run, ticking once a second. */
function Elapsed({ since }: { since: number }): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(1_000)
  return <>{formatNativeChatDuration((now - since) / 1000, t)}</>
}

/** What the bot has running, for its count and its cards. */
export function useBotViewWork(
  bot: Bot,
  activity: BotActivity,
  chats: readonly BotChatTreeChat[]
): {
  homeReplying: boolean
  workers: BotActivity['workers']
  others: BotSessionActivityRow[]
  sideChats: BotChatTreeChat[]
  count: number
} {
  const homeReplying = useAppStoreKey(
    'agentStatusByPaneKey',
    (statuses) =>
      bot.chatSessionId !== null &&
      statuses.get(chatPaneKey(bot.chatSessionId))?.state === 'working'
  )
  const workers = activity.workers.filter(stillGoing)
  const others = activity.inProgress.filter((row) => row.kind !== 'worker' && stillGoing(row))
  const sideChats = chats.filter(
    (chat) => chat.origin === 'side' && chat.live === 'replying' && !chat.closed && !chat.run
  )
  return {
    homeReplying,
    workers,
    others,
    sideChats,
    count: (homeReplying ? 1 : 0) + workers.length + others.length + sideChats.length
  }
}

export function BotViewWorkCards({
  bot,
  work,
  itemsByWorker
}: {
  bot: Bot
  work: ReturnType<typeof useBotViewWork>
  /** The item each worker reports to, which its card names in place of where it started. */
  itemsByWorker: ReadonlyMap<string, BotItem>
}): React.JSX.Element {
  const t = useTranslate()
  const target = botTarget(bot)
  const running = t('components.botView.running', 'Running')
  const open = t('components.botView.open', 'Open')
  // A card with a chat behind it opens that chat on the page's right, to watch it and message it.
  const chats = useBotViewSessionOpener(bot)
  const homeChat = t('components.botView.homeChat', 'Home Chat')
  return (
    <>
      {work.homeReplying ? (
        <BotViewBranch>
          <BotViewCard
            tone="running"
            label={running}
            title={homeChat}
            detail={t('components.botView.replying', 'Replying')}
            openLabel={open}
            onOpen={
              bot.chatSessionId
                ? chats.open(bot.chatSessionId, homeChat, () => void openBotHomeTab(bot))
                : () => void openBotHomeTab(bot)
            }
            selected={bot.chatSessionId ? chats.selected(bot.chatSessionId) : false}
          />
        </BotViewBranch>
      ) : null}
      {work.workers.map((row) => {
        const opener = botWorkerRowOpener(row, target)
        const item = itemsByWorker.get(row.key)
        const workerChat = row.worker?.chatSessionId ?? null
        const title = row.title || t('bots.activity.worker', 'Worker')
        return (
          <BotViewBranch key={row.key}>
            <BotViewCard
              tone="running"
              label={running}
              title={title}
              detail={row.worker?.progressNote ?? null}
              aside={row.worker ? <Elapsed since={row.worker.startedAt} /> : null}
              meta={
                <>
                  <span className="min-w-0 truncate">
                    {item
                      ? `${formatBotItemNumber(item.number)} ${item.title}`
                      : originText(row.origin, t)}
                  </span>
                  {row.worker?.agent ? (
                    <span className="ml-auto shrink-0 font-mono">{row.worker.agent}</span>
                  ) : null}
                </>
              }
              openLabel={open}
              onOpen={
                workerChat && opener ? chats.open(workerChat, title, opener) : (opener ?? undefined)
              }
              selected={workerChat ? chats.selected(workerChat) : false}
            />
          </BotViewBranch>
        )
      })}
      {work.others.map((row) =>
        row.kind === 'run' ? (
          <BotViewBranch key={row.key}>
            <BotViewCard
              tone="running"
              label={running}
              title={row.automationName}
              detail={t('components.botView.automationRun', 'Automation run')}
              aside={<Elapsed since={row.at} />}
              openLabel={open}
              onOpen={
                row.sessionId
                  ? chats.open(row.sessionId, row.automationName, () =>
                      openBotAutomation(bot.hostId, row.automationId, row.runId)
                    )
                  : () => openBotAutomation(bot.hostId, row.automationId, row.runId)
              }
              selected={row.sessionId ? chats.selected(row.sessionId) : false}
            />
          </BotViewBranch>
        ) : row.kind === 'thread' ? (
          <BotViewBranch key={row.key}>
            <BotViewCard
              tone="running"
              label={running}
              title={row.title}
              detail={t('components.botView.thread', '{{source}} thread', { source: row.source })}
              openLabel={open}
              onOpen={chats.open(row.sessionId, row.title, () =>
                openBotSession(bot, row.sessionId)
              )}
              selected={chats.selected(row.sessionId)}
            />
          </BotViewBranch>
        ) : null
      )}
      {work.sideChats.map((chat) => (
        <BotViewBranch key={chat.chatId}>
          <BotViewCard
            tone="running"
            label={running}
            title={chat.title}
            detail={chat.preview || t('components.botView.replying', 'Replying')}
            meta={<span>{t('components.botView.sideChat', 'Side chat')}</span>}
            openLabel={open}
            onOpen={chats.open(chat.chatId, chat.title, () => openBotSession(bot, chat.chatId))}
            selected={chats.selected(chat.chatId)}
          />
        </BotViewBranch>
      ))}
    </>
  )
}
