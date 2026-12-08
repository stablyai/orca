// An item's Activity on the phone, in the desktop's order and words: comments on their own cards (an
// agent's question with its question lines), and one muted line per other event between them; comments
// sent from the box that the host's read doesn't show yet come last, as sent. A reply's quote shows its
// question: scrolled to the middle and briefly lit, as the desktop's comment box does (a tap has no focus ring).
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Platform, type HostInstance } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import {
  botItemActivity,
  botItemLiveAskKey,
  botItemWaitEntryKey,
  botItemWorkerStopReason,
  type BotItemActivityEntry
} from '../../../../src/shared/bots/bot-item-activity'
import { botItemActorName } from '../../../../src/shared/bots/bot-item-actor-name'
import type { Bot } from '../../../../src/shared/bot-types'
import { linkedWaitsOnly } from '../../../../src/shared/automations/item-wait-events'
import { MobileItemWaitEndedLine, MobileItemWaitSetLine } from './MobileItemWaitLines'
import type { BotItem, BotItemEvent } from '../../../../src/shared/bots/bot-items'
import type { BotItemPendingComments } from '../../../../src/shared/bots/bot-item-pending-comments'
import { botItemRepliedAsks } from '../../../../src/shared/bots/bot-item-replying'
import { botItemPendingWordsBesideAnswers } from '../../../../src/shared/bots/bot-item-sent-answers'
import {
  isBotItemSentComment,
  type BotItemSentAnswers
} from '../../../../src/shared/bots/use-bot-item-question-steps'
import {
  mobileBotItemCommentWords,
  type MobileBotItemAttachmentSource
} from './MobileBotItemCommentAttachments'
import { formatPhoneSnoozeTime } from './bot-item-snooze-time'
import { fieldName, statusWord, str } from './bot-item-activity-words'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { Pressable, View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { useReducedMotionEnabled } from '../../platform/accessibility/use-reduced-motion'
import type { MobileBotAvatarSource } from '../host-bot-row-facts'
import { MobileBotItemCommentCard } from './MobileBotItemCommentCard'
import { MobileBotItemActivityIcon } from './MobileBotItemActivityIcon'
import { useMobileMessageTime } from '../../session/native-chat/transcript/messages/use-mobile-message-time'

const ICON = 16

/** One event's words: muted, the people and states in it a step stronger. */
function Line({ children, numberOfLines }: { children: ReactNode; numberOfLines?: number }) {
  return (
    <Text variant="subhead" tone="muted" numberOfLines={numberOfLines}>
      {children}
    </Text>
  )
}

function Actor({ children }: { children: ReactNode }) {
  return (
    <Text variant="subhead" tone="muted" weight="medium">
      {children}
    </Text>
  )
}

/** "changed done means ⌄": the before and after open on tap, as on the desktop. */
function FieldChange({ by, field, change }: { by: string; field: string; change: unknown }) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const diff: { from?: unknown; to?: unknown } =
    typeof change === 'object' && change !== null ? change : {}
  return (
    <View>
      <Pressable
        onPress={() => setOpen(!open)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        className="flex-row items-center gap-1"
      >
        <Line>
          <Actor>{by}</Actor>{' '}
          {t('bots.items.activity.changed', 'changed {{field}}', { field: fieldName(field, t) })}
        </Line>
        <View className={open ? undefined : '-rotate-90'}>
          <Icon icon={ChevronDown} size={16} color={colors.mutedForeground} />
        </View>
      </Pressable>
      {open ? (
        <View className="mt-0.5 gap-0.5 border-l-2 border-separator pl-2">
          {str(diff.from) ? (
            <Text variant="subhead" tone="muted" className="line-through">
              {str(diff.from)}
            </Text>
          ) : null}
          {str(diff.to) ? <Text variant="subhead">{str(diff.to)}</Text> : null}
        </View>
      ) : null}
    </View>
  )
}

type EventLineProps = { event: BotItemEvent; item: BotItem; viewer?: Pick<Bot, 'shareViewer'> }
function EventLine({ event, item, viewer }: EventLineProps) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const by = botItemActorName(event, item, t, viewer)
  const { data } = event
  switch (event.kind) {
    case 'commented':
      return <Line>{mobileBotItemCommentWords(data)}</Line>
    case 'edited': {
      const fields = typeof data.fields === 'object' && data.fields !== null ? data.fields : {}
      return (
        <>
          {Object.entries(fields).map(([field, change]) => (
            <FieldChange key={field} by={by} field={field} change={change} />
          ))}
        </>
      )
    }
    case 'status': {
      const note = str(data.note)
      const closed = (value: unknown) => value === 'done' || value === 'canceled'
      const reopened = closed(data.from) && !closed(data.to)
      return (
        <Line>
          <Actor>{by}</Actor>{' '}
          {data.to === 'done'
            ? t('bots.items.activity.closed', 'marked this done')
            : data.to === 'canceled'
              ? t('bots.items.activity.canceled', 'canceled this')
              : reopened
                ? t('bots.items.activity.reopened', 'reopened this')
                : t('bots.items.activity.moved', 'moved this to')}
          {closed(data.to) || reopened ? null : (
            <>
              {' '}
              <Actor>{statusWord(data.to, t)}</Actor>
            </>
          )}
          {note ? `: ${note}` : null}
        </Line>
      )
    }
    case 'made':
      return (
        <Line>
          <Actor>{by}</Actor>{' '}
          {data.status === 'needs_you'
            ? t('bots.items.activity.madeNeedsYou', 'added this item as Needs you')
            : t('bots.items.activity.made', 'added this item')}
        </Line>
      )
    case 'linked': {
      const waits = linkedWaitsOnly(data)
      return waits ? (
        <MobileItemWaitSetLine by={by} automations={waits} />
      ) : (
        <Line>
          <Actor>{by}</Actor>{' '}
          {t('bots.items.activity.linked', 'linked {{links}}', {
            links: Array.isArray(data.links) ? data.links.join(', ') : ''
          })}
        </Line>
      )
    }
    case 'wait_ended':
      return <MobileItemWaitEndedLine data={data} />
    case 'snoozed':
      return (
        <Line>
          <Actor>{by}</Actor>{' '}
          {typeof data.until === 'number'
            ? t('bots.items.activity.snoozed', 'snoozed this until {{when}}', {
                when: formatPhoneSnoozeTime(data.until, event.at, intlLocale)
              })
            : t('bots.items.activity.snoozedBare', 'snoozed this')}
        </Line>
      )
    case 'unsnoozed':
      // Ended early by a new question, a close or the owner's own move: the next line says which.
      return data.early ? (
        <Line>{t('bots.items.activity.snoozeEnded', 'Back from snooze early')}</Line>
      ) : (
        <Line>
          <Actor>{by}</Actor> {t('bots.items.activity.unsnoozed', 'unsnoozed this')}
        </Line>
      )
  }
}

function WorkerLine({
  entry,
  actor
}: {
  entry: Extract<BotItemActivityEntry, { kind: 'worker' }>
  actor: string
}) {
  const t = useMobileTranslation()
  const name = entry.link.title ?? entry.link.ref
  const title = <Actor>{name}</Actor>
  const started =
    entry.phase === 'started'
      ? t(
          'bots.items.activity.startedAfterActor',
          `· ${t('bots.items.activity.workerStarted', 'Worker started:')}`,
          { fallbackLng: false }
        )
      : null
  const label = started === null ? undefined : `${actor} ${started} ${name}`
  const setWebTitle = useCallback(
    (node: HostInstance | null) => {
      if (node instanceof HTMLElement && label !== undefined) {
        node.title = label
      }
    },
    [label]
  )
  if (started !== null) {
    return (
      <Text
        variant="subhead"
        tone="muted"
        numberOfLines={1}
        accessibilityLabel={label}
        ref={Platform.OS === 'web' ? setWebTitle : undefined}
      >
        <Actor>{actor}</Actor> {started} {title}
      </Text>
    )
  }
  const failed = entry.link.state === 'failed' || entry.link.state === 'stopped'
  const reason = botItemWorkerStopReason(entry.link)
  return (
    <View>
      <Line>
        {failed
          ? t('bots.items.activity.workerFailed', 'Worker stopped:')
          : t('bots.items.activity.workerFinished', 'Worker finished:')}{' '}
        {title}
        {reason ? ` - ${reason}` : null}
      </Line>
      {entry.link.report ? <Line numberOfLines={2}>{entry.link.report.subject}</Line> : null}
    </View>
  )
}

export function MobileBotItemActivity({
  viewer,
  item,
  events,
  botName,
  attachments,
  botAvatar,
  pending,
  onReveal,
  sent,
  asking
}: {
  /** The bot as this phone has it: a teammate's copy names who is looking. */
  viewer: Pick<Bot, 'shareViewer'>
  item: BotItem
  events: readonly BotItemEvent[]
  botName: string
  /** Comments sent from the box that the item's read doesn't show yet: last, as sent. */
  pending: Pick<BotItemPendingComments, 'shown' | 'retry' | 'discard'>
  attachments: MobileBotItemAttachmentSource
  /** The item's bot's picture, beside its comments. */
  botAvatar: MobileBotAvatarSource
  /** Scrolls the page to a span measured in the window. */
  onReveal: (y: number, height: number, animated: boolean) => void
  /** Answers just posted as one comment. */
  sent: BotItemSentAnswers | null
  /** The docked answer card asks the waiting question now, so its comment doesn't repeat it. */
  asking: boolean
}) {
  const t = useMobileTranslation()
  const time = useMobileMessageTime()
  const still = useReducedMotionEnabled() === true
  const cards = useRef(new Map<string, HostInstance>())
  const [flash, setFlash] = useState<{ id: string; at: number } | null>(null)
  const endFlash = useCallback(() => setFlash(null), [])
  const entries = botItemActivity(item, events)
  // Its move shows as the Status row's subtitle while the item waits.
  const waitKey = botItemWaitEntryKey(item, entries)
  const liveAsk = botItemLiveAskKey(entries)
  const comments = new Set(
    entries.flatMap((entry) => (entry.kind === 'comment' ? [entry.key] : []))
  )
  // Null while the question isn't in the Activity read so far.
  const showQuestion = (id: string | undefined): (() => void) | null =>
    id && comments.has(id)
      ? () => {
          // Measured now: on the web, layout events miss a card moved by Show more or Show earlier.
          cards.current.get(id)?.measureInWindow((_x, y, _width, height) => {
            onReveal(y, height, !still)
            setFlash({ id, at: Date.now() })
          })
        }
      : null
  // The questions replies on their way answer, read once rather than per row.
  const replied = botItemRepliedAsks(pending.shown)
  return (
    <View>
      {entries.map((entry) =>
        // Its wait shows under Status.
        entry.key === waitKey ? null : entry.kind === 'comment' ? (
          <MobileBotItemCommentCard
            viewer={viewer}
            key={entry.key}
            item={item}
            // A reply already sent for this question answers it, before the host's read says so.
            entry={
              entry.waiting && (replied.unknown || replied.asks.has(entry.event.id))
                ? { ...entry, waiting: false }
                : entry
            }
            attachments={attachments}
            botAvatar={botAvatar}
            ref={(node) => {
              if (node) {
                cards.current.set(entry.key, node)
              } else {
                cards.current.delete(entry.key)
              }
            }}
            onShowQuestion={showQuestion(entry.replyTo?.eventId)}
            onShowLive={
              entry.ended === 'replaced' && liveAsk !== entry.key
                ? showQuestion(liveAsk ?? undefined)
                : null
            }
            sent={sent}
            asking={asking}
            {...(flash?.id === entry.key ? { flash: { at: flash.at, still, end: endFlash } } : {})}
          />
        ) : (
          <View
            key={entry.key}
            className={
              entry.kind === 'worker' && entry.phase === 'started'
                ? 'flex-row items-center gap-2 px-4 py-1'
                : 'flex-row items-start gap-2 px-4 py-2'
            }
          >
            {/* The glyph sits on the rows' text edge, centred on the first line; its words start 8 after it. */}
            <View className="h-5 w-4 items-center justify-center">
              <MobileBotItemActivityIcon entry={entry} size={ICON} />
            </View>
            <View className="min-w-0 flex-1">
              {entry.kind === 'worker' ? (
                <WorkerLine entry={entry} actor={botName} />
              ) : (
                <EventLine event={entry.event} item={item} viewer={viewer} />
              )}
            </View>
            <Text variant="footnote" tone="muted" accessibilityLabel={time.full(entry.at)}>
              {time.label(entry.at)}
            </Text>
          </View>
        )
      )}
      {pending.shown.map((sending) => {
        const { event, failed, mayHaveArrived, intent } = sending
        const onLines = isBotItemSentComment({ failed, intent }, sent)
        const beside = onLines ? botItemPendingWordsBesideAnswers(sending) : null
        return (
          <MobileBotItemCommentCard
            key={event.id}
            viewer={viewer}
            item={item}
            entry={beside === null ? { event, waiting: false } : { event, waiting: false, beside }}
            attachments={attachments}
            botAvatar={botAvatar}
            failed={
              failed
                ? {
                    retry: mayHaveArrived ? null : () => pending.retry(event.id),
                    discard: () => pending.discard(event.id)
                  }
                : undefined
            }
          />
        )
      })}
      {entries.length > 0 || pending.shown.length > 0 ? null : (
        <View className="px-4 pt-1">
          <Line>{t('bots.items.activity.noComments', 'No comments yet.')}</Line>
        </View>
      )}
    </View>
  )
}
