// An item's Activity on the phone, in the desktop's order and words: comments on their own cards (an
// agent's question with its question lines), and one muted line per other event between them; comments
// sent from the box that the host's read doesn't show yet come last, as sent. A reply's quote shows its
// question: scrolled to the middle and briefly lit, as the desktop's comment box does (a tap has no focus ring).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Pressable, Text, View, type HostInstance } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import {
  botItemActivity,
  botItemLiveAskKey,
  botItemWaitEntryKey,
  type BotItemActivityEntry
} from '../../../../src/shared/bots/items/bot-item-activity'
import type { Bot } from '../../../../src/shared/bot-types'
import type { BotItem, BotItemEvent } from '../../../../src/shared/bots/items/bot-items'
import type { BotItemPendingComments } from '../../../../src/shared/bots/items/bot-item-pending-comments'
import { botItemRepliedAsks } from '../../../../src/shared/bots/items/bot-item-replying'
import { botItemPendingCommentRow } from '../../../../src/shared/bots/items/bot-item-pending-comment-row'
import type { BotItemSentAnswers } from '../../../../src/shared/bots/items/use-bot-item-question-steps'
import type { MobileBotItemAttachmentSource } from './MobileBotItemCommentAttachments'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { styles as stylesSheet } from './mobile-bot-item-activity-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { pressedStyle } from '../../theme/mobile-theme'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import type { MobileBotAvatarSource } from '../host-bot-row-facts'
import { MobileBotTextButton } from '../core/MobileBotTextButton'
import {
  botItemFoldedAskSummary,
  splitBotItemActivityBeforeLiveAsk
} from './bot-item-activity-fold'
import { MobileBotItemFoldedAskCard } from './MobileBotItemFoldedAskCard'
import { MobileBotItemEventLine, MobileBotItemWorkerLine } from './MobileBotItemActivityEventLine'
import { botItemUnansweredComment } from '../../../../src/shared/bots/items/bot-item-comment-wait'
import { MobileBotItemCommentWaitCard } from './MobileBotItemCommentWaitCard'
import { MobileBotItemCommentCard } from './MobileBotItemCommentCard'
import { MobileBotItemActivityIcon } from './MobileBotItemActivityIcon'
import { useMobileMessageTime } from '../../session/native-chat/transcript/messages/use-mobile-message-time'

const ICON = 14

/** Where a card starts within the Activity, whatever the scroll. The page only draws on the web. */
function topWithin(root: unknown, card: unknown): number | null {
  return root instanceof HTMLElement && card instanceof HTMLElement
    ? card.getBoundingClientRect().top - root.getBoundingClientRect().top
    : null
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
  answeredThisVisit,
  asking,
  hasEarlier = false,
  earlierFailed = false,
  onLoadEarlier,
  onExpandEarlier,
  onEarlierShown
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
  /** Ask event ids answered during this visit; stay expanded after the host confirms them. */
  answeredThisVisit?: ReadonlySet<string>
  /** The docked answer card asks the waiting question now, so its comment doesn't repeat it. */
  asking: boolean
  /** Host has older activity pages beyond the loaded events. */
  hasEarlier?: boolean
  /** The last ask for those pages failed. */
  earlierFailed?: boolean
  onLoadEarlier?: () => void
  /** Called when the reader opens collapsed earlier activity so tail-follow stops pulling them down. */
  onExpandEarlier?: () => void
  /** Earlier activity the reader asked for was drawn, moving what they saw down by `added`. */
  onEarlierShown?: (added: number) => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const time = useMobileMessageTime()
  const still = useReduceMotion()
  const cards = useRef(new Map<string, HostInstance>())
  const [flash, setFlash] = useState<{ id: string; at: number } | null>(null)
  // Latch fold once initial activity (and any paged-back waiting ask) loads; open once that ask stops waiting.
  const [foldVisit, setFoldVisit] = useState<'pending' | 'open' | { askId: string }>('pending')
  const [expandedAsks, setExpandedAsks] = useState<ReadonlySet<string>>(() => new Set())
  const [pendingReveal, setPendingReveal] = useState<{ id: string; at: number } | null>(null)
  const endFlash = useCallback(() => setFlash(null), [])
  const unanswered = pending.shown.at(-1)?.event ?? botItemUnansweredComment(events)
  const [openedOn] = useState(unanswered?.id)
  const entries = botItemActivity(item, events)
  // Its move shows as the Status row's subtitle while the item waits.
  const waitKey = botItemWaitEntryKey(item, entries)
  const visibleEntries = waitKey ? entries.filter((entry) => entry.key !== waitKey) : entries
  const liveAsk = botItemLiveAskKey(visibleEntries)
  const { earlier, recent } = splitBotItemActivityBeforeLiveAsk(visibleEntries, liveAsk)
  const waitingOn = item.waitingAsk ?? item.question?.eventId
  const waitingLoading =
    hasEarlier === true &&
    waitingOn !== undefined &&
    !events.some((event) => event.id === waitingOn)
  const nextFold: 'pending' | 'open' | { askId: string } =
    foldVisit === 'open' || (typeof foldVisit === 'object' && liveAsk !== foldVisit.askId)
      ? 'open'
      : foldVisit === 'pending' && events.length > 0 && !waitingLoading
        ? liveAsk !== null && earlier.length > 0
          ? { askId: liveAsk }
          : 'open'
        : foldVisit
  if (nextFold !== foldVisit) {
    setFoldVisit(nextFold)
  }
  const earlierKeys = new Set(earlier.map((entry) => entry.key))
  const earlierFolded = typeof nextFold === 'object' && earlier.length > 0
  const shownEntries = earlierFolded ? recent : visibleEntries
  const root = useRef<HostInstance>(null)
  // The first comment shown when the reader asked for earlier activity, and its place in the Activity.
  const kept = useRef<{ id: string; top: number; from: string } | null>(null)
  const shownFrom = `${earlierFolded}:${events[0]?.id}`
  const keepPlace = () => {
    const id = shownEntries.find((entry) => cards.current.has(entry.key))?.key
    const top = id === undefined ? null : topWithin(root.current, cards.current.get(id))
    kept.current = id === undefined || top === null ? null : { id, top, from: shownFrom }
  }
  useLayoutEffect(() => {
    const place = kept.current
    const top = place && topWithin(root.current, cards.current.get(place.id))
    if (!place || top === null) {
      return
    }
    // Until the earlier entries are drawn, anything else that moves the comment only changes its place.
    if (place.from === shownFrom) {
      place.top = top
      return
    }
    kept.current = null
    onEarlierShown?.(top - place.top)
  })
  const comments = new Set(
    visibleEntries.flatMap((entry) => (entry.kind === 'comment' ? [entry.key] : []))
  )
  // Measure and flash a card after expanding it from a collapsed ask or earlier-activity fold.
  useEffect(() => {
    if (!pendingReveal) {
      return
    }
    const { id, at } = pendingReveal
    const frame = requestAnimationFrame(() => {
      cards.current.get(id)?.measureInWindow((_x, y, _width, height) => {
        onReveal(y, height, !still)
        setFlash({ id, at })
      })
      setPendingReveal((current) => (current?.at === at ? null : current))
    })
    return () => cancelAnimationFrame(frame)
  }, [pendingReveal, onReveal, still])
  // Null while the question isn't in the Activity read so far.
  const showQuestion = (id: string | undefined): (() => void) | null =>
    id && comments.has(id)
      ? () => {
          const needsUnfoldEarlier = earlierFolded && earlierKeys.has(id)
          const needsExpandAsk = !expandedAsks.has(id) && !cards.current.has(id)
          if (needsUnfoldEarlier || needsExpandAsk) {
            onExpandEarlier?.()
            if (needsUnfoldEarlier) {
              setFoldVisit('open')
            }
            if (needsExpandAsk) {
              setExpandedAsks((prev) => new Set(prev).add(id))
            }
            setPendingReveal({ id, at: Date.now() })
            return
          }
          // Measured now: on the web, layout events miss a card moved by Show more or Show earlier.
          cards.current.get(id)?.measureInWindow((_x, y, _width, height) => {
            onReveal(y, height, !still)
            setFlash({ id, at: Date.now() })
          })
        }
      : null
  // The questions replies on their way answer, read once rather than per row.
  const replied = botItemRepliedAsks(pending.shown)
  const expandAsk = (id: string) => {
    onExpandEarlier?.()
    setExpandedAsks((prev) => new Set(prev).add(id))
  }
  const renderEntry = (entry: BotItemActivityEntry) => {
    if (entry.kind !== 'comment') {
      return (
        <View
          key={entry.key}
          style={[
            styles.event,
            entry.kind === 'worker' && entry.phase === 'started' && styles.workerStart
          ]}
        >
          <View style={styles.eventIcon}>
            <MobileBotItemActivityIcon entry={entry} size={ICON} />
          </View>
          <View style={styles.eventBody}>
            {entry.kind === 'worker' ? (
              <MobileBotItemWorkerLine entry={entry} actor={botName} />
            ) : (
              <MobileBotItemEventLine event={entry.event} item={item} viewer={viewer} />
            )}
          </View>
          <Text style={styles.meta} accessibilityLabel={time.full(entry.at)}>
            {time.label(entry.at)}
          </Text>
        </View>
      )
    }
    const effective =
      entry.waiting && (replied.unknown || replied.asks.has(entry.event.id))
        ? { ...entry, waiting: false }
        : entry
    const keepExpanded =
      expandedAsks.has(entry.key) ||
      answeredThisVisit?.has(entry.event.id) === true ||
      sent?.askId === entry.event.id ||
      replied.asks.has(entry.event.id) ||
      (entry.waiting && replied.unknown)
    const foldedSummary = botItemFoldedAskSummary(effective, { keepExpanded })
    if (foldedSummary) {
      return (
        <MobileBotItemFoldedAskCard
          key={entry.key}
          summary={foldedSummary}
          at={entry.at}
          onExpand={() => expandAsk(entry.key)}
        />
      )
    }
    return (
      <MobileBotItemCommentCard
        viewer={viewer}
        key={entry.key}
        item={item}
        // A reply already sent for this question answers it, before the host's read says so.
        entry={effective}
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
    )
  }
  const loadEarlier =
    hasEarlier && onLoadEarlier
      ? () => {
          keepPlace()
          onExpandEarlier?.()
          setFoldVisit('open')
          onLoadEarlier()
        }
      : null
  return (
    <View ref={root}>
      {earlierFolded ? (
        <Pressable
          testID="bot-item-show-earlier"
          accessibilityRole="button"
          accessibilityState={{ expanded: false }}
          onPress={() => {
            keepPlace()
            onExpandEarlier?.()
            setFoldVisit('open')
          }}
          style={({ pressed }) => [styles.earlierButton, pressed && pressedStyle]}
        >
          <ChevronDown size={ICON} color={colors.textMuted} strokeWidth={2} />
          <Text style={styles.earlierLabel}>
            {t('bots.items.view.showEarlierCount', 'Show {{count}} earlier', {
              count: earlier.length
            })}
          </Text>
        </Pressable>
      ) : loadEarlier && earlierFailed ? (
        <View style={styles.earlierFailed} accessibilityRole="alert">
          <Text style={styles.earlierFailedText}>
            {t('bots.items.view.earlierFailed', 'Couldn’t show earlier.')}
          </Text>
          <MobileBotTextButton
            label={t('bots.items.retry', 'Retry')}
            accent
            onPress={loadEarlier}
          />
        </View>
      ) : loadEarlier ? (
        <MobileBotTextButton
          label={t('bots.items.view.showEarlier', 'Show earlier')}
          onPress={loadEarlier}
        />
      ) : null}
      {shownEntries.map(renderEntry)}
      {pending.shown.map((comment) => {
        const row = botItemPendingCommentRow(comment, { sent })
        return (
          <MobileBotItemCommentCard
            key={comment.event.id}
            viewer={viewer}
            item={item}
            entry={row.entry}
            attachments={attachments}
            botAvatar={botAvatar}
            notice={row.notice}
            onRetry={() => pending.retry(comment.event.id)}
            onDiscard={() => pending.discard(comment.event.id)}
          />
        )
      })}
      {unanswered ? (
        <MobileBotItemCommentWaitCard
          key={unanswered.id}
          client={attachments.client}
          item={item}
          comment={unanswered}
          botAvatar={botAvatar}
          held={unanswered.id !== openedOn}
        />
      ) : null}
      {entries.length > 0 || pending.shown.length > 0 ? null : (
        <Text style={[styles.line, styles.none]}>
          {t('bots.items.activity.noComments', 'No comments yet.')}
        </Text>
      )}
    </View>
  )
}
