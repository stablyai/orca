import { memo, useState } from 'react'
import { Check } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../shared/bot-types'
import {
  botItemActivityAt,
  formatBotItemNumber,
  parseBotItemPrRef,
  type BotItem
} from '../../../../../shared/bots/bot-items'
import { botItemQuestionLine } from '../../../../../shared/bots/bot-item-ask'
import { botItemGroupName } from '../../../../../shared/bots/bot-item-status-name'
import { structuralValuesEqual } from '../../../../../shared/collections/structural-value-equality'
import { BotRowHoverCard } from '../BotPanelRow'
import { botErrorMessage } from '../bot-presentation'
import { sameRowProps } from './BotItemRow'
import { BotItemRowFace } from './BotItemRowFace'
import { formatBotItemSnoozeTime } from './bot-item-snooze-time'
import { botItemWaitingCard } from './bot-item-waiting-card'
import { setBotItemsStatus } from './use-bot-items'

type Props = {
  bot: Bot
  face: boolean
  item: BotItem
  now: number
  stale: boolean
  unseen: boolean
  context: string | null
  onOpen: (item: BotItem) => void
}

function workingLabel(item: BotItem, t: Translate): string | null {
  const workers = item.links.filter((link) => link.kind === 'dispatch' && link.state === 'working')
  if (workers.length) {
    return t('bots.activity.running', '{{value0}} running', { value0: workers.length })
  }
  const link = item.links.find((link) => link.kind === 'pr')
  const pr = link && parseBotItemPrRef(link.ref)
  return pr ? t('bots.items.link.pr', 'PR #{{number}}', { number: pr.number }) : null
}

function cardLabel(item: BotItem, stale: boolean, now: number, t: Translate): string | null {
  if (stale) {
    return botItemGroupName('stale', t)
  }
  if (item.snoozedUntil !== null && item.snoozedUntil > now) {
    return t('bots.items.snooze.rowUntil', 'until {{when}}', {
      when: formatBotItemSnoozeTime(item.snoozedUntil, now)
    })
  }
  if (item.status === 'needs_you' && item.question) {
    const count = item.question.decisions?.reduce((sum, step) => sum + step.replies.length, 0) ?? 0
    return count > 1
      ? t('bots.items.board.options', '{{count}} options', { count })
      : t('bots.items.board.question', 'Question')
  }
  return item.status === 'working' ? workingLabel(item, t) : null
}

async function finishItem(
  bot: Bot,
  uid: string,
  setSaving: (saving: boolean) => void
): Promise<void> {
  setSaving(true)
  try {
    await setBotItemsStatus(bot, [uid], 'done')
  } catch (error) {
    toast.error(botErrorMessage(error))
  } finally {
    setSaving(false)
  }
}

function Card({ bot, face, item, now, stale, unseen, context, onOpen }: Props): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [saving, setSaving] = useState(false)
  const { status, title } = item
  const question = status === 'needs_you' ? item.question : null
  const wait = status === 'waiting' ? item.wait : null
  const reminder = botItemWaitingCard(item, now, t, formatBotItemSnoozeTime)
  const canFinish = status !== 'needs_you' && status !== 'done' && status !== 'canceled'
  const subtitle = question
    ? question.gist || question.decisions?.[0]?.question || question.text
    : wait?.text || reminder?.heading
  const label = cardLabel(item, stale, now, t)
  const done = t('bots.items.row.done', 'Done')
  return (
    <div
      data-bot-item={item.number}
      data-board-uid={item.uid}
      className={cn(
        'group/card relative min-w-0 rounded-md border bg-card text-card-foreground shadow-xs hover:border-foreground/25',
        (status === 'needs_you' || status === 'working') && 'border-l-2 border-l-(--item-color)',
        status === 'canceled' && 'opacity-70'
      )}
    >
      <BotRowHoverCard
        card={
          <>
            {question ? (
              <BotItemQuestionCard title={title} question={question} />
            ) : (
              <p className="font-medium text-foreground">{title}</p>
            )}
            {reminder && <p>{reminder.heading}</p>}
            {wait && <p>{wait.text}</p>}
            {context && <p className="text-muted-foreground">{context}</p>}
          </>
        }
      >
        <button
          type="button"
          data-bot-item-open=""
          className="flex w-full min-w-0 flex-col gap-1.5 rounded-md p-2 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={() => onOpen(item)}
        >
          <span className="flex w-full min-w-0 items-start gap-1">
            {face && <BotItemRowFace bot={bot} />}
            <span
              className={cn(
                'line-clamp-2 min-w-0 flex-1 text-xs leading-4 font-medium wrap-anywhere',
                status === 'canceled' && 'line-through'
              )}
            >
              {title}
            </span>
            {unseen && (
              <span aria-hidden className="mt-1 size-1.5 shrink-0 rounded-full bg-foreground" />
            )}
          </span>
          {subtitle && (
            <span className="w-full truncate text-3xs text-muted-foreground">{subtitle}</span>
          )}
          <span className="flex h-5 w-full min-w-0 items-center gap-1 text-3xs tabular-nums text-muted-foreground">
            <span className="shrink-0 font-mono">{formatBotItemNumber(item.number)}</span>
            {label && (
              <span
                className="min-w-0 truncate rounded px-1.5 py-0.5 font-medium text-card-foreground"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--item-color) 12%, transparent)'
                }}
              >
                {label}
              </span>
            )}
            <span
              className={cn(
                'ml-auto shrink-0 whitespace-nowrap',
                canFinish &&
                  'min-w-6 text-right group-hover/card:invisible group-focus-within/card:invisible'
              )}
            >
              {formatUiShortTimeAgo(botItemActivityAt(item, now), locale, now)}
            </span>
          </span>
        </button>
      </BotRowHoverCard>
      {canFinish && (
        <span className="pointer-events-none absolute right-2 bottom-1.5 opacity-0 group-hover/card:pointer-events-auto group-hover/card:opacity-100 group-focus-within/card:pointer-events-auto group-focus-within/card:opacity-100">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost-inset"
                size="icon-xs"
                aria-label={done}
                disabled={saving}
                onClick={() => void finishItem(bot, item.uid, setSaving)}
              >
                <Check className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {done}
            </TooltipContent>
          </Tooltip>
        </span>
      )}
    </div>
  )
}

// In progress also shows live worker and PR links, which can change without an item write.
export const BotItemBoardCard = memo(
  Card,
  (prev, next) =>
    sameRowProps(prev, next) &&
    (next.item.status !== 'working' || structuralValuesEqual(prev.item.links, next.item.links))
)

function BotItemQuestionCard({
  title,
  question
}: {
  title: string
  question: NonNullable<BotItem['question']>
}): React.JSX.Element {
  const t = useTranslate()
  // A host before question lines sends only the words.
  const gist = question.gist ?? botItemQuestionLine(question.text)
  return (
    <>
      <p className="font-medium text-foreground">{title}</p>
      {gist ? <p className="mt-1 truncate text-muted-foreground">{gist}</p> : null}
      {question.decisions?.map((decision) => (
        <div key={decision.question} className="mt-2">
          <p className="text-foreground">{botItemQuestionLine(decision.question)}</p>
          {decision.replies.length > 0 ? (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {decision.replies.map((reply) => (
                <span
                  key={reply.label}
                  className="rounded-[10px] border border-question-option-border px-2 py-0.5 text-[11.5px] leading-4 text-foreground"
                >
                  {reply.label}
                  {reply.recommended ? (
                    <span className="ml-[5px] whitespace-nowrap text-[10.5px] text-muted-foreground">
                      {t('bots.items.ask.recommended', 'Recommended')}
                    </span>
                  ) : null}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ))}
    </>
  )
}
