import { memo } from 'react'
import { Pause, Server, Unplug } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentQuestionIcon } from '@/components/agent/status/AgentQuestionIcon'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { cn } from '@/lib/class-names'
import type { BotBoardCard } from '../../../../../shared/bots/bot-board-snapshot'
import { BotAvatarTile } from '../avatars/BotAvatar'
import { BotRowLineText } from '../sidebar/rows/BotRowActivityLine'

type BotDashboardCardProps = {
  card: BotBoardCard
  now: number
  onOpen: (card: BotBoardCard) => void
}

/** One bot on the board, drawn from its card data alone so the pop-out window can draw it too. */
export const BotDashboardCard = memo(function BotDashboardCard({
  card,
  now,
  onOpen
}: BotDashboardCardProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { down, paused, status, line, limit } = card
  const hasExchange = card.prompt !== null || card.reply !== null
  const at = down ? null : (card.exchangeAt ?? card.lineAt)
  const needsYou = card.lane === 'needsYou'
  const StateIcon = down ? Unplug : paused ? Pause : null
  return (
    <button
      type="button"
      onClick={() => onOpen(card)}
      data-bot-dashboard-card={card.key}
      className={cn(
        'flex w-full flex-col gap-1.5 rounded-lg border p-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        needsYou
          ? 'border-agent-question/40 bg-agent-question/[0.06] hover:border-agent-question/60 hover:bg-agent-question/10'
          : 'border-border/60 bg-card hover:border-border hover:bg-accent/40',
        (paused || down) && 'opacity-70'
      )}
    >
      <div className="flex w-full min-w-0 items-center gap-1.5">
        <BotAvatarTile
          src={card.avatarSrc}
          fallback={card.avatarFallback}
          className="size-4 shrink-0 rounded-[4px] text-[9px]"
        />
        <span
          className={cn(
            'min-w-0 truncate text-[12.5px]',
            card.unread ? 'font-semibold text-foreground' : 'font-medium text-foreground/90'
          )}
        >
          {card.name}
        </span>
        <span className="ml-auto flex shrink-0 items-center text-muted-foreground">
          {StateIcon ? (
            <StateIcon className="size-3" aria-hidden />
          ) : status === 'active' || status === 'inactive' ? null : (
            <StatusIndicator status={status} />
          )}
        </span>
      </div>

      {hasExchange ? (
        <div className="flex w-full flex-col gap-0.5">
          {card.prompt ? (
            <div className="line-clamp-1 text-2xs leading-snug text-muted-foreground">
              <span className="font-medium text-foreground/45">
                {t('dashboardPopout.card.you', 'You')}
              </span>{' '}
              {card.prompt}
            </div>
          ) : null}
          {card.reply ? (
            <div className="line-clamp-2 text-xs leading-snug text-foreground/90">
              <span className="font-medium text-foreground/45">{card.name}</span> {card.reply}
            </div>
          ) : null}
        </div>
      ) : card.purpose ? (
        <div className="line-clamp-2 w-full text-xs leading-snug text-muted-foreground">
          {card.purpose}
        </div>
      ) : null}

      {needsYou && card.ask ? (
        <div className="flex w-full items-start gap-1 rounded-md bg-agent-question/15 px-1.5 py-1 text-[11px] text-agent-question-text ring-1 ring-inset ring-agent-question/25">
          <AgentQuestionIcon className="mt-px size-3 shrink-0" />
          <span className="line-clamp-2">{card.ask}</span>
        </div>
      ) : null}

      <div className="flex w-full min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
        {card.hostLabel ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                role="img"
                aria-label={t('bots.row.runsOn', 'Runs on {{host}}', { host: card.hostLabel })}
                className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-[5px] bg-muted-foreground/10"
              >
                <Server className="size-3" aria-hidden />
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {card.hostLabel}
            </TooltipContent>
          </Tooltip>
        ) : null}
        <span className="min-w-0 flex-1 truncate">
          {card.lane === 'working' && card.action && !down ? (
            card.action
          ) : hasExchange && line?.kind === 'activity' && !limit && !down ? null : (
            <BotRowLineText
              line={line}
              limit={limit}
              now={now}
              down={down}
              fallback={paused ? t('bots.row.paused', 'Paused') : t('bots.row.idle', 'Idle')}
            />
          )}
        </span>
        {at !== null ? (
          <span className="shrink-0 pl-1 tabular-nums">
            {formatUiShortTimeAgo(at, intlLocale, now)}
          </span>
        ) : null}
      </div>
    </button>
  )
})
