// One event in an item's Activity as its card: the sentence, its actor first, heads it (each locale's
// words are written around the actor); a status note and an edit's before and after go in its body.
// Orca's own events stay one muted line on the rail, with no card.
import { useContext, useState } from 'react'
import {
  AlarmClock,
  AlarmClockOff,
  Hourglass,
  Link,
  Pencil,
  Plus,
  UserRoundPen
} from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { BotFoldChevron } from '../../sidebar/BotFoldChevron'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  botItemEventAssignee,
  isSameBotItemActorAssignee
} from '../../../../../../shared/bots/items/bot-item-schema'
import {
  BOT_ITEM_STATUSES,
  type BotItem,
  type BotItemEvent
} from '../../../../../../shared/bots/items/bot-items'
import {
  botItemActorName,
  showsBotItemSenderHeader
} from '../../../../../../shared/bots/items/bot-item-actor-name'
import {
  itemWaitEnded,
  linkedWaitsOnly
} from '../../../../../../shared/automations/item-wait-events'
import { BotItemBotNamesContext, botItemOwnerAssigneeLabel } from '../BotItemAssigneeMenu'
import { botItemStatusName } from '../status/bot-item-status-name'
import { BotItemActivityCard, BotItemActorAvatar } from './BotItemActivityCard'
import { BotItemStatusIcon } from '../status/BotItemStatusIcon'
import { BOT_ITEM_RAIL_ICON, BOT_ITEM_RAIL_ROW } from './bot-item-activity-rail'
import { BotItemLinkedRefs } from './BotItemLinkedRefs'
import { BOT_ITEM_MARKDOWN_MUTED, BotItemMarkdown } from '../BotItemMarkdown'
import { ItemWaitEndedLine, ItemWaitSetLine } from './ItemWaitLines'
import { formatBotItemSnoozeTime } from '../status/bot-item-snooze-time'
import { NativeChatMessageTimestamp } from '../../../native-chat/messages/rows/NativeChatMessageTimestamp'

export const BOT_ITEM_ACTOR = 'font-medium text-foreground/80'
// Where a linked event's refs go in its translated sentence.
const LINKS_SLOT = '\u0000'

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function statusWord(value: unknown, t: Translate): string {
  const status = BOT_ITEM_STATUSES.find((entry) => entry === value)
  return status ? botItemStatusName(status, t) : str(value)
}

function fieldName(field: string, t: Translate): string {
  return field === 'doneMeans'
    ? t('bots.items.field.doneMeans', 'Done means')
    : field === 'description'
      ? t('bots.items.field.description', 'description')
      : t('bots.items.field.title', 'title')
}

function Diff({ from, to }: { from: string; to: string }): React.JSX.Element {
  return (
    <span className="mt-0.5 mb-1.5 ml-4 flex flex-col gap-px border-l-2 border-border pl-2 whitespace-pre-wrap">
      {from ? <del className="text-muted-foreground">{from}</del> : null}
      {to ? <span className="text-foreground">{to}</span> : null}
    </span>
  )
}

function FieldChange({ field, change }: { field: string; change: unknown }): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const label = fieldName(field, t)
  const diff: { from?: unknown; to?: unknown } =
    typeof change === 'object' && change !== null ? change : {}
  return (
    <div>
      <Button
        type="button"
        variant="link-quiet"
        size="inlineInherit"
        aria-expanded={open}
        aria-label={t('bots.items.activity.changed', 'changed {{field}}', { field: label })}
        className="flex min-h-6 max-w-full text-left whitespace-normal"
        onClick={() => setOpen(!open)}
      >
        <BotFoldChevron open={open} className="size-3" />
        <span className="first-letter:uppercase">{label}</span>
      </Button>
      {open ? <Diff from={str(diff.from)} to={str(diff.to)} /> : null}
    </div>
  )
}

function editedFields(data: BotItemEvent['data']): [string, unknown][] {
  return Object.entries(typeof data.fields === 'object' && data.fields !== null ? data.fields : {})
}

function assigneeLabel(
  v: unknown,
  names: ReadonlyMap<string, string>,
  t: Translate,
  bot: Bot
): string {
  const a = botItemEventAssignee(v)
  return !a
    ? ''
    : a.kind === 'owner'
      ? botItemOwnerAssigneeLabel(bot, t)
      : (a.botId && names.get(a.botId)) ||
        a.name ||
        t('bots.items.activity.anotherAgent', 'Another agent')
}

function otherBotName(e: BotItemEvent, item: BotItem, names: ReadonlyMap<string, string>) {
  if (e.actor.kind !== 'bot' || e.actor.botId === item.owner.botId) {
    return null
  }
  const from = e.kind === 'reassigned' ? botItemEventAssignee(e.data.from) : null
  return (
    names.get(e.actor.botId) ??
    (from?.kind === 'bot' && from.botId === e.actor.botId ? from.name : null)
  )
}

/** Events with their own card header leave the actor out of the body. */
function EventBody({
  bot,
  actorName,
  event,
  statusGlyph = true
}: {
  bot: Bot
  actorName: string
  event: BotItemEvent
  /** Off where the row's own icon already shows the destination. */
  statusGlyph?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const botNames = useContext(BotItemBotNamesContext)
  const by = <b className={BOT_ITEM_ACTOR}>{actorName}</b>
  const { data } = event
  switch (event.kind) {
    case 'commented':
      return <>{str(data.text)}</>
    case 'edited':
      return (
        <>
          {showsBotItemSenderHeader(event.actor) ? null : by}
          {editedFields(data).map(([field, change]) => (
            <FieldChange key={field} field={field} change={change} />
          ))}
        </>
      )
    case 'status': {
      const closed = (value: unknown) => value === 'done' || value === 'canceled'
      const reopened = closed(data.from) && !closed(data.to)
      const status = BOT_ITEM_STATUSES.find((entry) => entry === data.to)
      // The destination's glyph: before its name, or after a close's words, which name it.
      const glyph = (className: string) =>
        status && statusGlyph ? (
          <BotItemStatusIcon status={status} className={`${className} inline-block align-[-1px]`} />
        ) : null
      return (
        <>
          {by}{' '}
          {data.to === 'done'
            ? t('bots.items.activity.closed', 'marked this done')
            : data.to === 'canceled'
              ? t('bots.items.activity.canceled', 'canceled this')
              : reopened
                ? t('bots.items.activity.reopenedTo', 'reopened this to')
                : t('bots.items.activity.moved', 'moved this to')}
          {closed(data.to) ? (
            glyph('ml-1')
          ) : (
            <>
              {' '}
              {glyph('mr-1')}
              <b className={BOT_ITEM_ACTOR}>{statusWord(data.to, t)}</b>
            </>
          )}
        </>
      )
    }
    case 'made':
      return (
        <>
          {by}{' '}
          {data.status === 'needs_you'
            ? t('bots.items.activity.madeNeedsYou', 'added this item as Needs you')
            : t('bots.items.activity.made', 'added this item')}
        </>
      )
    case 'linked': {
      const waits = linkedWaitsOnly(data)
      if (waits) {
        return <ItemWaitSetLine by={by} automations={waits} />
      }
      const words = Array.isArray(data.links) ? data.links.map(String) : []
      // The sentence is translated around its refs, which render with their own break points.
      const [before = '', after = ''] = t('bots.items.activity.linked', 'linked {{links}}', {
        links: LINKS_SLOT
      }).split(LINKS_SLOT)
      return (
        <>
          {by} {before}
          <BotItemLinkedRefs links={words} />
          {after}
        </>
      )
    }
    case 'cleanup_hold_released':
      return (
        <>
          {by} {t('bots.items.activity.cleanupHoldReleased', 'released the cleanup hold on')}{' '}
          <b className={BOT_ITEM_ACTOR}>{str(data.checkout)}</b>
        </>
      )
    case 'reassigned': {
      const from = isSameBotItemActorAssignee(event.actor, botItemEventAssignee(data.from))
        ? ''
        : assigneeLabel(data.from, botNames, t, bot)
      const label = from
        ? t('bots.items.activity.reassignedFrom', 'reassigned this from {{from}} to', { from })
        : t('bots.items.activity.reassignedTo', 'reassigned this to')
      return (
        <>
          {by} {label} <b className={BOT_ITEM_ACTOR}>{assigneeLabel(data.to, botNames, t, bot)}</b>
        </>
      )
    }
    case 'snoozed':
      return (
        <>
          {by}{' '}
          {typeof data.until === 'number'
            ? t('bots.items.activity.snoozed', 'snoozed this until {{when}}', {
                when: formatBotItemSnoozeTime(data.until, event.at)
              })
            : t('bots.items.activity.snoozedBare', 'snoozed this')}
        </>
      )
    case 'wait_ended': {
      // The Activity list leaves out one it can't read.
      const ended = itemWaitEnded(data)
      return ended ? <ItemWaitEndedLine bot={bot} ended={ended} /> : null
    }
    case 'unsnoozed':
      // Ended early by a new question, a close or the owner's own move: the next line says which.
      return data.early ? (
        <>{t('bots.items.activity.snoozeEnded', 'Back from snooze early')}</>
      ) : (
        <>
          {by} {t('bots.items.activity.unsnoozed', 'unsnoozed this')}
        </>
      )
  }
}

function EventIcon({ event }: { event: BotItemEvent }): React.JSX.Element | null {
  switch (event.kind) {
    case 'made':
      return <Plus className="size-3" />
    case 'edited':
      return <Pencil className="size-3" />
    case 'linked':
      return <Link className="size-3" />
    case 'cleanup_hold_released':
      return <Link className="size-3" />
    case 'wait_ended':
      return <Hourglass className="size-3" />
    case 'snoozed':
      return <AlarmClock className="size-3" />
    case 'unsnoozed':
      return <AlarmClockOff className="size-3" />
    case 'reassigned':
      return <UserRoundPen className="size-3" />
    case 'status': {
      const status = BOT_ITEM_STATUSES.find((entry) => entry === event.data.to)
      return status ? <BotItemStatusIcon status={status} /> : null
    }
    case 'commented':
      return null
  }
}

/** Orca's own event: its glyph on the rail, the sentence and the time on one muted line. */
function OrcaEventRow({
  event,
  sentence
}: {
  event: BotItemEvent
  sentence: React.ReactNode
}): React.JSX.Element {
  const note = event.kind === 'status' || event.kind === 'reassigned' ? str(event.data.note) : ''
  return (
    <div
      className={cn(
        'relative flex min-w-0 flex-wrap items-start gap-x-2 px-4 py-[3px] text-xs leading-[18px] text-muted-foreground',
        BOT_ITEM_RAIL_ROW
      )}
    >
      <span
        className={cn(
          'flex h-[18px] w-5 shrink-0 items-center justify-center bg-[var(--bot-item-surface,var(--sidebar))]',
          event.kind !== 'edited' && 'self-center',
          BOT_ITEM_RAIL_ICON
        )}
      >
        <EventIcon event={event} />
      </span>
      {/* Any long word (a path, a URL, a linked ref) wraps, so the page never scrolls sideways. */}
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {sentence}
        {note ? `: ${note}` : null}
      </div>
      {/* A narrow list puts the time under the line, so dates don't squeeze it. */}
      <span className="flex shrink-0 @max-[320px]/item-activity:basis-full @max-[320px]/item-activity:pl-7">
        <NativeChatMessageTimestamp
          timestamp={event.at}
          className="text-2xs text-muted-foreground"
        />
      </span>
    </div>
  )
}

export const BOT_ITEM_EVENT_BODY =
  'text-[13px] leading-[19px] text-muted-foreground [overflow-wrap:anywhere]'

export function BotItemEventCard({
  bot,
  item,
  event
}: {
  bot: Bot
  item: BotItem
  event: BotItemEvent
}): React.JSX.Element | null {
  const t = useTranslate()
  const botNames = useContext(BotItemBotNamesContext)
  const viewerAccountId = useAppStoreKey('orcaProfileAuthStatus', (s) => s?.cloud?.userId)
  // The Activity list leaves out a wait's end it can't read.
  if (event.kind === 'wait_ended' && !itemWaitEnded(event.data)) {
    return null
  }
  const name =
    otherBotName(event, item, botNames) ?? botItemActorName(event, item, t, bot, viewerAccountId)
  const orca = !showsBotItemSenderHeader(event.actor)
  const card = {
    avatar: <BotItemActorAvatar bot={bot} actor={event.actor} name={name} />,
    name,
    tag: event.kind === 'edited' ? <Pencil aria-hidden className="size-3" /> : null,
    at: event.at,
    quiet: true
  }
  const sentence = <EventBody bot={bot} actorName={name} event={event} statusGlyph={!orca} />
  if (orca) {
    return <OrcaEventRow event={event} sentence={sentence} />
  }
  if (
    event.kind === 'edited' ||
    event.kind === 'wait_ended' ||
    (event.kind === 'unsnoozed' && event.data.early)
  ) {
    return (
      <BotItemActivityCard {...card}>
        <div className={BOT_ITEM_EVENT_BODY}>{sentence}</div>
      </BotItemActivityCard>
    )
  }
  const note = event.kind === 'status' || event.kind === 'reassigned' ? str(event.data.note) : ''
  return (
    <BotItemActivityCard {...card} heading={sentence}>
      {note ? (
        <div className={BOT_ITEM_EVENT_BODY}>
          <BotItemMarkdown text={note} className={BOT_ITEM_MARKDOWN_MUTED} />
        </div>
      ) : null}
    </BotItemActivityCard>
  )
}
