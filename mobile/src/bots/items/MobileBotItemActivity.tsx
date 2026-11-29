// An item's Activity on the phone, in the desktop's order and words: comments on their own cards (an
// agent's question with its question lines), and one muted line per other event between them; comments
// sent from the box that the host's read doesn't show yet come last, as sent. A reply's quote shows its
// question: scrolled to the middle and briefly lit, as the desktop's comment box does (a tap has no focus ring).
import { useCallback, useRef, useState } from 'react'
import { Pressable, Text, View, type HostInstance } from 'react-native'
import {
  AlarmClock,
  AlarmClockOff,
  Hourglass,
  ChevronDown,
  CircleCheck,
  CircleX,
  Link,
  Pencil,
  Play,
  Plus
} from 'lucide-react-native'
import {
  botItemActivity,
  botItemLiveAskKey,
  botItemWaitEntryKey,
  botItemWorkerStopReason,
  type BotItemActivityEntry
} from '../../../../src/shared/bots/bot-item-activity'
import { botItemActorName } from '../../../../src/shared/bots/bot-item-actor-name'
import { linkedWaitsOnly } from '../../../../src/shared/automations/item-wait-events'
import { MobileItemWaitEndedLine, MobileItemWaitSetLine } from './MobileItemWaitLines'
import {
  BOT_ITEM_STATUSES,
  type BotItem,
  type BotItemEvent
} from '../../../../src/shared/bots/bot-items'
import {
  botItemPendingCommentSendingSince,
  type BotItemPendingComments
} from '../../../../src/shared/bots/bot-item-pending-comments'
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
import { spacing, typography } from '../../theme/mobile-theme'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useReducedMotionEnabled } from '../../platform/accessibility/use-reduced-motion'
import type { MobileBotAvatarSource } from '../host-bot-row-facts'
import { MobileBotItemCommentCard } from './MobileBotItemCommentCard'
import { MobileBotItemStatusIcon } from './MobileBotItemStatusIcon'
import { useMobileMessageTime } from '../../session/native-chat/transcript/messages/use-mobile-message-time'

const ICON = 14

/** "changed done means ⌄": the before and after open on tap, as on the desktop. */
function FieldChange({ by, field, change }: { by: string; field: string; change: unknown }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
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
        style={styles.inline}
      >
        <Text style={styles.line}>
          <Text style={styles.actor}>{by}</Text>{' '}
          {t('bots.items.activity.changed', 'changed {{field}}', { field: fieldName(field, t) })}
        </Text>
        <ChevronDown
          size={12}
          color={colors.textMuted}
          style={open ? undefined : styles.chevronClosed}
        />
      </Pressable>
      {open ? (
        <View style={styles.diff}>
          {str(diff.from) ? <Text style={styles.removed}>{str(diff.from)}</Text> : null}
          {str(diff.to) ? <Text style={styles.added}>{str(diff.to)}</Text> : null}
        </View>
      ) : null}
    </View>
  )
}

function EventLine({ event, item }: { event: BotItemEvent; item: BotItem }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const by = botItemActorName(event, item, t)
  const { data } = event
  switch (event.kind) {
    case 'commented':
      return <Text style={styles.line}>{mobileBotItemCommentWords(data)}</Text>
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
        <Text style={styles.line}>
          <Text style={styles.actor}>{by}</Text>{' '}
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
              <Text style={styles.actor}>{statusWord(data.to, t)}</Text>
            </>
          )}
          {note ? `: ${note}` : null}
        </Text>
      )
    }
    case 'made':
      return (
        <Text style={styles.line}>
          <Text style={styles.actor}>{by}</Text>{' '}
          {data.status === 'needs_you'
            ? t('bots.items.activity.madeNeedsYou', 'added this item as Needs you')
            : t('bots.items.activity.made', 'added this item')}
        </Text>
      )
    case 'linked': {
      const waits = linkedWaitsOnly(data)
      return waits ? (
        <MobileItemWaitSetLine by={by} automations={waits} />
      ) : (
        <Text style={styles.line}>
          <Text style={styles.actor}>{by}</Text>{' '}
          {t('bots.items.activity.linked', 'linked {{links}}', {
            links: Array.isArray(data.links) ? data.links.join(', ') : ''
          })}
        </Text>
      )
    }
    case 'wait_ended':
      return <MobileItemWaitEndedLine data={data} />
    case 'snoozed':
      return (
        <Text style={styles.line}>
          <Text style={styles.actor}>{by}</Text>{' '}
          {typeof data.until === 'number'
            ? t('bots.items.activity.snoozed', 'snoozed this until {{when}}', {
                when: formatPhoneSnoozeTime(data.until, event.at, intlLocale)
              })
            : t('bots.items.activity.snoozedBare', 'snoozed this')}
        </Text>
      )
    case 'unsnoozed':
      // Ended early by a new question, a close or the owner's own move: the next line says which.
      return data.early ? (
        <Text style={styles.line}>
          {t('bots.items.activity.snoozeEnded', 'Back from snooze early')}
        </Text>
      ) : (
        <Text style={styles.line}>
          <Text style={styles.actor}>{by}</Text>{' '}
          {t('bots.items.activity.unsnoozed', 'unsnoozed this')}
        </Text>
      )
  }
}

function WorkerLine({ entry }: { entry: Extract<BotItemActivityEntry, { kind: 'worker' }> }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const title = <Text style={styles.actor}>{entry.link.title ?? entry.link.ref}</Text>
  if (entry.phase === 'started') {
    return (
      <Text style={styles.line}>
        {t('bots.items.activity.workerStarted', 'Worker started:')} {title}
      </Text>
    )
  }
  const failed = entry.link.state === 'failed' || entry.link.state === 'stopped'
  const reason = botItemWorkerStopReason(entry.link)
  return (
    <View>
      <Text style={styles.line}>
        {failed
          ? t('bots.items.activity.workerFailed', 'Worker stopped:')
          : t('bots.items.activity.workerFinished', 'Worker finished:')}{' '}
        {title}
        {reason ? ` - ${reason}` : null}
      </Text>
      {entry.link.report ? (
        <Text style={styles.line} numberOfLines={2}>
          {entry.link.report.subject}
        </Text>
      ) : null}
    </View>
  )
}

type LineEntry = Exclude<BotItemActivityEntry, { kind: 'comment' }>

function EntryIcon({ entry }: { entry: LineEntry }) {
  const colors = useMobileColors()
  if (entry.kind === 'worker') {
    if (entry.phase === 'started') {
      return <Play size={ICON} color={colors.textMuted} />
    }
    return entry.link.state === 'failed' || entry.link.state === 'stopped' ? (
      <CircleX size={ICON} color={colors.statusRed} />
    ) : (
      <CircleCheck size={ICON} color={colors.statusGreen} />
    )
  }
  const { event } = entry
  switch (event.kind) {
    case 'made':
      return <Plus size={ICON} color={colors.textMuted} />
    case 'edited':
      return <Pencil size={ICON} color={colors.textMuted} />
    case 'linked':
      return <Link size={ICON} color={colors.textMuted} />
    case 'wait_ended':
      return <Hourglass size={ICON} color={colors.textMuted} />
    case 'snoozed':
      return <AlarmClock size={ICON} color={colors.textMuted} />
    case 'unsnoozed':
      return <AlarmClockOff size={ICON} color={colors.textMuted} />
    case 'status': {
      const status = BOT_ITEM_STATUSES.find((value) => value === event.data.to)
      return status ? <MobileBotItemStatusIcon status={status} /> : null
    }
    case 'commented':
      return null
  }
}

export function MobileBotItemActivity({
  item,
  events,
  attachments,
  botAvatar,
  pending,
  onReveal,
  sent,
  asking
}: {
  item: BotItem
  events: readonly BotItemEvent[]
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
  const styles = useThemedStyles(stylesSheet)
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
        // Its wait shows under Status; an answer reads on its question's lines.
        entry.key === waitKey ? null : entry.kind === 'comment' ? (
          entry.onAsk ? null : (
            <MobileBotItemCommentCard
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
              {...(flash?.id === entry.key
                ? { flash: { at: flash.at, still, end: endFlash } }
                : {})}
            />
          )
        ) : (
          <View key={entry.key} style={styles.event}>
            <View style={styles.eventIcon}>
              <EntryIcon entry={entry} />
            </View>
            <View style={styles.eventBody}>
              {entry.kind === 'worker' ? (
                <WorkerLine entry={entry} />
              ) : (
                <EventLine event={entry.event} item={item} />
              )}
            </View>
            <Text style={styles.meta} accessibilityLabel={time.full(entry.at)}>
              {time.label(entry.at)}
            </Text>
          </View>
        )
      )}
      {pending.shown.map((sending) => {
        const { event, failed, mayHaveArrived, intent } = sending
        // Answers posted as one comment show on their lines already: only the owner's words beside them.
        const onLines = isBotItemSentComment({ failed, intent }, sent)
        const beside = onLines ? botItemPendingWordsBesideAnswers(sending) : null
        return onLines && beside === null ? null : (
          <MobileBotItemCommentCard
            key={event.id}
            item={item}
            entry={beside === null ? { event, waiting: false } : { event, waiting: false, beside }}
            attachments={attachments}
            botAvatar={botAvatar}
            sendingSince={botItemPendingCommentSendingSince(sending)}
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
        <Text style={[styles.line, styles.none]}>
          {t('bots.items.activity.noComments', 'No comments yet.')}
        </Text>
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  event: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: LIST_ROW_PADDING
  },
  eventIcon: { width: 16, height: 20, alignItems: 'center', justifyContent: 'center' },
  eventBody: { flex: 1, minWidth: 0 },
  line: { fontSize: typography.bodySize, lineHeight: 20, color: colors.textMuted },
  none: { paddingHorizontal: LIST_ROW_PADDING, paddingTop: spacing.xs },
  actor: { fontWeight: '500', color: colors.textSecondary },
  inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  chevronClosed: { transform: [{ rotate: '-90deg' }] },
  diff: {
    marginTop: 2,
    paddingLeft: spacing.sm,
    borderLeftWidth: 2,
    borderLeftColor: colors.borderSubtle,
    gap: 2
  },
  removed: {
    fontSize: typography.bodySize,
    lineHeight: 20,
    color: colors.textMuted,
    textDecorationLine: 'line-through'
  },
  added: { fontSize: typography.bodySize, lineHeight: 20, color: colors.textPrimary },
  meta: { fontSize: typography.metaSize, color: colors.textMuted, fontVariant: ['tabular-nums'] }
}))
