import React, { memo } from 'react'
import { GitPullRequest, Cpu } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { cn } from '@/lib/class-names'
import {
  botItemActivityAt,
  formatBotItemNumber,
  isBotItemLive,
  isLiveBotItemWorker
} from '../../../../../shared/bots/bot-items'
import { BotAvatar } from '../../bots/BotAvatar'
import { BotItemStatusIcon } from '../../bots/items/BotItemStatusIcon'
import type { BotTaskEntry } from './bot-tasks-filtering'

export const BotTasksListRow = memo(function BotTasksListRow({
  entry,
  selected,
  showHostBadge,
  now,
  onSelect
}: {
  entry: BotTaskEntry
  selected: boolean
  showHostBadge: boolean
  now: number
  onSelect: (entry: BotTaskEntry) => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const { bot, item, hostLabel } = entry

  const liveWorkers = item.links.filter(
    (link) => link.kind === 'dispatch' && isLiveBotItemWorker(link.state)
  ).length
  const openPr = item.links.find(
    (link) =>
      (link.kind === 'pr' || link.kind === 'dispatch') &&
      link.pr?.shown === true &&
      (link.pr.state === 'open' || link.pr.state === 'draft')
  )
  const prNumber =
    openPr && (openPr.kind === 'pr' || openPr.kind === 'dispatch') && openPr.pr?.shown
      ? openPr.pr.number
      : null
  const age = formatUiShortTimeAgo(botItemActivityAt(item, now), locale, now)

  return (
    <button
      type="button"
      onClick={() => onSelect(entry)}
      data-testid={`bot-task-row-${item.number}`}
      className={cn(
        'group flex w-full items-start gap-2.5 border-b border-border/40 px-4 py-2.5 text-left transition',
        selected ? 'bg-accent text-foreground' : 'hover:bg-accent/50'
      )}
    >
      <span className="mt-0.5 shrink-0">
        <BotItemStatusIcon
          status={item.status}
          className={isBotItemLive(item) ? 'animate-pulse' : undefined}
        />
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-1.5">
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {formatBotItemNumber(item.number)}
          </span>
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
            {item.title}
          </span>
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
          <span className="inline-flex min-w-0 items-center gap-1">
            <BotAvatar bot={bot} className="size-3.5 shrink-0 rounded text-[9px]" />
            <span className="max-w-[120px] truncate">{bot.name}</span>
          </span>

          {showHostBadge && hostLabel ? (
            <span
              data-testid="bot-task-host-badge"
              className="rounded bg-muted px-1.5 py-0.2 text-[10px] font-medium text-muted-foreground"
            >
              {hostLabel}
            </span>
          ) : null}

          {liveWorkers > 0 ? (
            <span className="inline-flex items-center gap-0.5 text-sky-600 dark:text-sky-400">
              <Cpu className="size-3" aria-hidden />
              <span className="tabular-nums">
                {t('botTasks.row.workers', '{{count}} live', { count: liveWorkers })}
              </span>
            </span>
          ) : null}

          {prNumber !== null ? (
            <span className="inline-flex items-center gap-0.5 tabular-nums text-emerald-600 dark:text-emerald-400">
              <GitPullRequest className="size-3" aria-hidden />
              <span>#{prNumber}</span>
            </span>
          ) : null}

          <span className="ml-auto shrink-0 tabular-nums">{age}</span>
        </div>
      </div>

      {item.status === 'needs_you' ? (
        <span className="mt-0.5 shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
          {t('botTasks.row.answer', 'Answer')}
        </span>
      ) : null}
    </button>
  )
})
