// One event in an item's Activity as its card: the sentence, its actor first, heads it (each locale's
// words are written around the actor); a status note and an edit's before and after go in its body.
import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import type { Bot } from '../../../../../shared/bot-types'
import {
  BOT_ITEM_STATUSES,
  type BotItem,
  type BotItemEvent
} from '../../../../../shared/bots/bot-items'
import { botItemActorName } from '../../../../../shared/bots/bot-item-actor-name'
import { itemWaitEnded, linkedWaitsOnly } from '../../../../../shared/automations/item-wait-events'
import { botItemStatusName } from './bot-item-status-name'
import { BotItemActivityCard, BotItemActorAvatar } from './BotItemActivityCard'
import { BotItemStatusIcon } from './BotItemStatusIcon'
import { BotItemLinkedRefs } from './BotItemLinkedRefs'
import { ItemWaitEndedLine, ItemWaitSetLine } from './ItemWaitLines'
import { formatBotItemSnoozeTime } from './bot-item-snooze-time'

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
    ? t('bots.items.field.doneMeansLower', 'done means')
    : field === 'description'
      ? t('bots.items.field.description', 'description')
      : t('bots.items.field.title', 'title')
}

function Diff({ from, to }: { from: string; to: string }): React.JSX.Element {
  return (
    <span className="mt-0.5 flex flex-col gap-px border-l-2 border-border pl-2">
      {from ? <del className="text-muted-foreground">{from}</del> : null}
      {to ? <span className="text-foreground">{to}</span> : null}
    </span>
  )
}

/** "changed done means ›": the before and after open on click, in the card's body. */
function FieldChange({
  by,
  field,
  open,
  onToggle
}: {
  by: React.ReactNode
  field: string
  open: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="block">
      {by}{' '}
      <button
        type="button"
        aria-expanded={open}
        className="inline-flex items-center gap-0.5 hover:text-foreground"
        onClick={onToggle}
      >
        {t('bots.items.activity.changed', 'changed {{field}}', { field: fieldName(field, t) })}
        <ChevronRight className={open ? 'size-3 rotate-90' : 'size-3'} />
      </button>
    </span>
  )
}

function editedFields(data: BotItemEvent['data']): [string, unknown][] {
  return Object.entries(typeof data.fields === 'object' && data.fields !== null ? data.fields : {})
}

function assigneeLabel(value: unknown, bots: readonly Bot[], t: Translate): string {
  if (!value || typeof value !== 'object') {
    return ''
  }
  const kind = 'kind' in value ? value.kind : null
  if (kind === 'owner') {
    return t('bots.items.assignee.you', 'You')
  }
  if (kind === 'bot') {
    const botId = 'botId' in value && typeof value.botId === 'string' ? value.botId : ''
    const live = botId ? bots.find((entry) => entry.id === botId)?.name : undefined
    if (live) {
      return live
    }
    const recorded =
      'name' in value && typeof value.name === 'string' && value.name.trim() ? value.name : null
    return recorded ?? t('bots.items.activity.anotherAgent', 'Another agent')
  }
  return ''
}

function eventActorLabel(
  event: BotItemEvent,
  item: BotItem,
  bots: readonly Bot[],
  t: Translate
): string {
  if (event.actor.kind === 'bot') {
    const actorBotId = event.actor.botId
    const live = bots.find((entry) => entry.id === actorBotId)?.name
    if (live) {
      return live
    }
    if (event.kind === 'reassigned') {
      const from = event.data.from
      if (
        from &&
        typeof from === 'object' &&
        'kind' in from &&
        from.kind === 'bot' &&
        'botId' in from &&
        from.botId === actorBotId &&
        'name' in from &&
        typeof from.name === 'string' &&
        from.name.trim()
      ) {
        return from.name
      }
    }
  }
  return botItemActorName(event, item, t)
}

/** An event's sentence, its actor first; a status note and an edit's before and after go in the body. */
function EventBody({
  bot,
  bots,
  event,
  item,
  openFields,
  onToggleField
}: {
  bot: Bot
  bots: readonly Bot[]
  event: BotItemEvent
  item: BotItem
  openFields: ReadonlySet<string>
  onToggleField: (field: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const by = <b className={BOT_ITEM_ACTOR}>{eventActorLabel(event, item, bots, t)}</b>
  const { data } = event
  switch (event.kind) {
    case 'commented':
      return <>{str(data.text)}</>
    case 'edited':
      return (
        <>
          {editedFields(data).map(([field]) => (
            <FieldChange
              key={field}
              by={by}
              field={field}
              open={openFields.has(field)}
              onToggle={() => onToggleField(field)}
            />
          ))}
        </>
      )
    case 'status': {
      const closed = (value: unknown) => value === 'done' || value === 'canceled'
      const reopened = closed(data.from) && !closed(data.to)
      const status = BOT_ITEM_STATUSES.find((entry) => entry === data.to)
      // The destination's glyph: before its name, or after a close's words, which name it.
      const glyph = (className: string) =>
        status ? (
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
    case 'reassigned': {
      const from = assigneeLabel(data.from, bots, t)
      const to = assigneeLabel(data.to, bots, t)
      return (
        <>
          {by}{' '}
          {from
            ? t('bots.items.activity.reassignedFrom', 'reassigned this from {{from}} to', { from })
            : t('bots.items.activity.reassignedTo', 'reassigned this to')}{' '}
          <b className={BOT_ITEM_ACTOR}>{to}</b>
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
  const hostBots = useHostBots(bot.hostId)
  const [openFields, setOpenFields] = useState<ReadonlySet<string>>(() => new Set())
  // The Activity list leaves out a wait's end it can't read.
  if (event.kind === 'wait_ended' && !itemWaitEnded(event.data)) {
    return null
  }
  const name = eventActorLabel(event, item, hostBots, t)
  const card = {
    avatar: <BotItemActorAvatar bot={bot} actor={event.actor} name={name} />,
    name,
    at: event.at,
    quiet: true
  }
  const sentence = (
    <EventBody
      bot={bot}
      bots={hostBots}
      event={event}
      item={item}
      openFields={openFields}
      onToggleField={(field) => {
        const next = new Set(openFields)
        if (!next.delete(field)) {
          next.add(field)
        }
        setOpenFields(next)
      }}
    />
  )
  // A wait's end and an early return from snooze are whole sentences without their actor: it heads the card.
  if (event.kind === 'wait_ended' || (event.kind === 'unsnoozed' && event.data.early)) {
    return (
      <BotItemActivityCard {...card}>
        <div className={BOT_ITEM_EVENT_BODY}>{sentence}</div>
      </BotItemActivityCard>
    )
  }
  const note = event.kind === 'status' || event.kind === 'reassigned' ? str(event.data.note) : ''
  const diffs =
    event.kind === 'edited'
      ? editedFields(event.data).filter(([field]) => openFields.has(field))
      : []
  return (
    <BotItemActivityCard {...card} heading={sentence}>
      {note || diffs.length > 0 ? (
        <div className={BOT_ITEM_EVENT_BODY}>
          {note}
          {diffs.map(([field, change]) => {
            const diff: { from?: unknown; to?: unknown } =
              typeof change === 'object' && change !== null ? change : {}
            // Each before and after under its field's name, so several read apart from their headings.
            return (
              <div key={field} className="mt-1 first:mt-0">
                <div className="text-xs text-muted-foreground first-letter:uppercase">
                  {fieldName(field, t)}
                </div>
                <Diff from={str(diff.from)} to={str(diff.to)} />
              </div>
            )
          })}
        </div>
      ) : null}
    </BotItemActivityCard>
  )
}
