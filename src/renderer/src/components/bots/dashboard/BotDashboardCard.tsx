import { memo, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Pause, Server, Unplug } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { useWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useBotOthersWorkScope, useBotOwnChats } from '@/lib/bot-own-work'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { formatAgentToolPreview } from '../../../../../shared/agent-status/presentation/agent-row-tool-preview'
import { getAgentRowPrimaryText } from '../../../../../shared/agent-status/presentation/agent-row-primary-text'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { BotAvatar } from '../BotAvatar'
import { useBotRowDetails } from '../BotHoverDetails'
import { askOf } from '../BotHoverNeedsYou'
import { botRowLineAge, BotRowLineText } from '../BotRowActivityLine'
import { useBotNow } from '../use-bot-now'
import type { BotDashboardFact } from './use-bot-dashboard-facts'

const NO_LINKS: NonNullable<FolderWorkspace['externalConversations']> = []

/** The bot's newest exchange across its Home chat, linked threads and side chats, as the agents board shows a session's. */
function useBotLastExchange(fact: BotDashboardFact): AgentStatusEntry | null {
  const { bot, home } = fact
  const chats = useBotOwnChats(bot)
  const links = home.externalConversations ?? NO_LINKS
  // The panes its row line reads: Home chat, linked threads, side chats.
  const paneKeys = useMemo(
    () => [
      ...(bot.chatSessionId ? [chatPaneKey(bot.chatSessionId)] : []),
      ...links.map((link) => link.paneKey),
      ...(chats ?? []).map((chat) => chat.paneKey)
    ],
    [bot.chatSessionId, links, chats]
  )
  const entries = useAppStore(
    useShallow((state) =>
      paneKeys.flatMap((paneKey) => {
        const entry = state.agentStatusByPaneKey.get(paneKey)
        return entry && (entry.prompt || lastReply(entry)) ? [entry] : []
      })
    )
  )
  return entries.reduce<AgentStatusEntry | null>(
    (latest, entry) => (!latest || exchangeAt(entry) > exchangeAt(latest) ? entry : latest),
    null
  )
}

/** When the exchange's turn opened: tool and prompt pings advance `updatedAt`, not this. */
function exchangeAt(entry: AgentStatusEntry): number {
  return entry.turnStartedAt ?? entry.stateStartedAt
}

function lastReply(entry: AgentStatusEntry): string | undefined {
  return entry.lastAssistantMessageIsToolOutput
    ? entry.lastCompletedAssistantMessage
    : entry.lastAssistantMessage || entry.lastCompletedAssistantMessage
}

/** The first thing it waits on, in a line, as its hover card names them. */
function BotDashboardAsk({ fact }: { fact: BotDashboardFact }): React.JSX.Element | null {
  const t = useTranslate()
  const now = useBotNow(fact.bot)
  const ask = now.ownNeeds[0]
  if (!ask) {
    return null
  }
  const { title, detail } = askOf(ask, fact.bot, t)
  return (
    <div className="flex w-full items-start gap-1 rounded-md bg-agent-question/15 px-1.5 py-1 text-[11px] text-agent-question-text ring-1 ring-inset ring-agent-question/25">
      <AgentQuestionIcon className="mt-px size-3 shrink-0" />
      <span className="line-clamp-2">
        {title} · {detail}
      </span>
    </div>
  )
}

type BotDashboardCardProps = {
  fact: BotDashboardFact
  onOpen: (fact: BotDashboardFact) => void
}

export const BotDashboardCard = memo(function BotDashboardCard({
  fact,
  onOpen
}: BotDashboardCardProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { bot, home, lane, unread } = fact
  const details = useBotRowDetails(bot, home)
  const { workspaceId, status, hostLabel, down, description, line, limit, now } = details
  const exchange = useBotLastExchange(fact)
  const others = useBotOthersWorkScope(bot)
  const current = useWorktreeAgentRows(workspaceId, true, bot.hostId).find(
    (row) => row.state === 'working' && !others.hasPane(row.paneKey)
  )
  const action = current
    ? formatAgentToolPreview(current.entry, current.state) || getAgentRowPrimaryText(current.entry)
    : ''
  const reply = exchange ? lastReply(exchange) : undefined
  const age = down
    ? null
    : exchange
      ? formatUiShortTimeAgo(exchangeAt(exchange), intlLocale, now)
      : botRowLineAge(line, now, intlLocale)
  const needsYou = lane === 'needsYou'
  const StateIcon = down ? Unplug : bot.paused ? Pause : null
  return (
    <button
      type="button"
      onClick={() => onOpen(fact)}
      data-bot-dashboard-card={fact.key}
      className={cn(
        'flex w-full flex-col gap-1.5 rounded-lg border p-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        needsYou
          ? 'border-agent-question/40 bg-agent-question/[0.06] hover:border-agent-question/60 hover:bg-agent-question/10'
          : 'border-border/60 bg-card hover:border-border hover:bg-accent/40',
        (bot.paused || down) && 'opacity-70'
      )}
    >
      <div className="flex w-full min-w-0 items-center gap-1.5">
        <BotAvatar bot={bot} className="size-4 shrink-0 rounded-[4px] text-[9px]" />
        <span
          className={cn(
            'min-w-0 truncate text-[12.5px]',
            unread ? 'font-semibold text-foreground' : 'font-medium text-foreground/90'
          )}
        >
          {bot.name}
        </span>
        <span className="ml-auto flex shrink-0 items-center text-muted-foreground">
          {StateIcon ? (
            <StateIcon className="size-3" aria-hidden />
          ) : status === 'active' || status === 'inactive' ? null : (
            <StatusIndicator status={status} />
          )}
        </span>
      </div>

      {exchange ? (
        <div className="flex w-full flex-col gap-0.5">
          {exchange.prompt ? (
            <div className="line-clamp-1 text-2xs leading-snug text-muted-foreground">
              <span className="font-medium text-foreground/45">
                {t('dashboardPopout.card.you', 'You')}
              </span>{' '}
              {exchange.prompt}
            </div>
          ) : null}
          {reply ? (
            <div className="line-clamp-2 text-xs leading-snug text-foreground/90">
              <span className="font-medium text-foreground/45">{bot.name}</span> {reply}
            </div>
          ) : null}
        </div>
      ) : description ? (
        <div className="line-clamp-2 w-full text-xs leading-snug text-muted-foreground">
          {description}
        </div>
      ) : null}

      {needsYou && !down && !bot.paused ? <BotDashboardAsk fact={fact} /> : null}

      <div className="flex w-full min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
        {hostLabel ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                role="img"
                aria-label={t('bots.row.runsOn', 'Runs on {{host}}', { host: hostLabel })}
                className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-[5px] bg-muted-foreground/10"
              >
                <Server className="size-3" aria-hidden />
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {hostLabel}
            </TooltipContent>
          </Tooltip>
        ) : null}
        <span className="min-w-0 flex-1 truncate">
          {lane === 'working' && action && !down ? (
            action
          ) : exchange && line?.kind === 'activity' && !limit && !down ? null : (
            <BotRowLineText
              line={line}
              limit={limit}
              now={now}
              down={down}
              fallback={bot.paused ? t('bots.row.paused', 'Paused') : t('bots.row.idle', 'Idle')}
            />
          )}
        </span>
        {age ? <span className="shrink-0 pl-1 tabular-nums">{age}</span> : null}
      </div>
    </button>
  )
})
