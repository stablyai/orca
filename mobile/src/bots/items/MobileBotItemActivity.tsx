// An item's Activity on the phone, in the desktop's order and words: comments on their own cards (an
// agent's question with its question lines), and one muted line per other event between them; comments
// sent from the box that the host's read doesn't show yet come last, as sent. A reply's quote shows its
// question: scrolled to the middle and briefly lit, as the desktop's comment box does (a tap has no focus ring).
import { useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, Text, View, type HostInstance } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import {
  botItemActivity,
  botItemLiveAskKey,
  botItemWaitEntryKey,
  type BotItemActivityEntry
} from '../../../../src/shared/bots/items/bot-item-activity'
import {
  DEFAULT_BOT_ITEM_INITIAL_SCROLL_POSITION,
  type BotItemInitialScrollPosition
} from '../../../../src/shared/bots/bot-item-scroll-position'
import { useBotItemInitialScrollPositionState } from './bot-item-scroll-position-preference'
export { useBotItemFollowOnOpen } from './bot-item-scroll-position-preference'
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
  resolveMobileActivityFold,
  type MobileActivityFoldVisit
} from './bot-item-activity-fold'
import { MobileBotItemFoldedAskCard } from './MobileBotItemFoldedAskCard'
import { MobileBotItemEventLine, MobileBotItemWorkerLine } from './MobileBotItemActivityEventLine'
import { botItemUnansweredComment } from '../../../../src/shared/bots/items/bot-item-comment-wait'
import { MobileBotItemCommentWaitCard } from './MobileBotItemCommentWaitCard'
import { MobileBotItemCommentCard } from './MobileBotItemCommentCard'
import { MobileBotItemActivityIcon } from './MobileBotItemActivityIcon'
import { useMobileMessageTime } from '../../session/native-chat/transcript/messages/use-mobile-message-time'
import { usePhoneAccountOn } from '../../account/phone-account'

const ICON = 14

export type MobileBotItemInitialScrollInstruction =
  | { kind: 'bottom' }
  | { kind: 'top' }
  | { kind: 'entry'; y: number }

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
  scopeKey,
  initialScrollPosition: initialScrollPositionProp,
  onInitialScroll,
  readerMoved = false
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
  /** Identifies the current item visit for one-shot initial scroll positioning. */
  scopeKey?: string
  /** Where Activity opens initially: at the bottom (default) or right after the owner's last reply. */
  initialScrollPosition?: BotItemInitialScrollPosition
  /** Called once per item visit under 'last-reply' once the initial scroll target is measurable. */
  onInitialScroll?: (instruction: MobileBotItemInitialScrollInstruction) => void
  /** True once the reader scrolls or jumps during this visit so delayed reads never force a fold. */
  readerMoved?: boolean
}) {
  const { position: storedInitialScrollPosition, ready: storedScrollPositionReady } =
    useBotItemInitialScrollPositionState()
  const initialScrollPositionReady =
    initialScrollPositionProp !== undefined || storedScrollPositionReady
  const initialScrollPosition =
    initialScrollPositionProp ??
    storedInitialScrollPosition ??
    DEFAULT_BOT_ITEM_INITIAL_SCROLL_POSITION
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const time = useMobileMessageTime()
  const still = useReduceMotion()
  const cards = useRef(new Map<string, HostInstance>())
  const entryNodes = useRef(new Map<string, HostInstance>())
  const initialScrolledScope = useRef<string | null>(null)
  const [flash, setFlash] = useState<{ id: string; at: number } | null>(null)
  // Latch fold once preference + initial activity (and any paged-back waiting ask) are ready.
  const [foldVisit, setFoldVisit] = useState<MobileActivityFoldVisit>({ kind: 'pending' })
  const openEarlier = () =>
    setFoldVisit((prev) => ({
      kind: 'open',
      expandBoundaryKey:
        prev.kind === 'open' || prev.kind === 'before-entry' ? prev.expandBoundaryKey : null
    }))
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
  const waitingOn = item.waitingAsk ?? item.question?.eventId
  const waitingLoading =
    hasEarlier === true &&
    waitingOn !== undefined &&
    !events.some((event) => event.id === waitingOn)
  const viewerAccountId = usePhoneAccountOn()?.account?.userId ?? null
  const scrollViewer = {
    shareViewer: viewer.shareViewer,
    viewerAccountId,
    isPairedViewer: true
  }
  const { lastReplyView, nextFold, earlier, recent, expandFromIndex } = resolveMobileActivityFold({
    entries: visibleEntries,
    liveAsk,
    initialScrollPosition,
    initialScrollPositionReady,
    waitingLoading,
    readerMoved,
    viewer: scrollViewer,
    foldVisit
  })
  // Target comes from pre-fold visible entries so folding the viewer's last reply never maps to 'top'.
  const initialTarget = lastReplyView.scrollTarget
  if (nextFold !== foldVisit) {
    setFoldVisit(nextFold)
  }
  const earlierKeys = new Set(earlier.map((entry) => entry.key))
  const earlierFolded =
    (nextFold.kind === 'before-ask' || nextFold.kind === 'before-entry') && earlier.length > 0
  const shownEntries = earlierFolded ? recent : visibleEntries
  const entryIndexByKey = new Map(visibleEntries.map((entry, index) => [entry.key, index]))
  const initialTargetKey = initialTarget.kind === 'entry' ? initialTarget.entryKey : null
  const scrollScope = scopeKey ?? item.uid
  useEffect(() => {
    if (
      !initialScrollPositionReady ||
      initialScrollPosition !== 'last-reply' ||
      !onInitialScroll ||
      events.length === 0 ||
      waitingLoading ||
      readerMoved ||
      initialScrolledScope.current === scrollScope
    ) {
      return
    }
    if (initialTarget.kind === 'bottom' || initialTarget.kind === 'top') {
      initialScrolledScope.current = scrollScope
      onInitialScroll({ kind: initialTarget.kind })
      return
    }
    const entryKey = initialTargetKey
    if (!entryKey) {
      return
    }
    const frame = requestAnimationFrame(() => {
      const node = entryNodes.current.get(entryKey)
      if (!node) {
        return
      }
      initialScrolledScope.current = scrollScope
      node.measureInWindow((_x, y) => {
        onInitialScroll({ kind: 'entry', y })
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [
    initialScrollPositionReady,
    initialScrollPosition,
    onInitialScroll,
    events.length,
    waitingLoading,
    readerMoved,
    scrollScope,
    initialTarget.kind,
    initialTargetKey
  ])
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
              openEarlier()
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
          ref={(node) => {
            if (node) {
              entryNodes.current.set(entry.key, node)
            } else {
              entryNodes.current.delete(entry.key)
            }
          }}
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
    const visibleIndex = entryIndexByKey.get(entry.key) ?? -1
    const keepExpanded =
      expandedAsks.has(entry.key) ||
      answeredThisVisit?.has(entry.event.id) === true ||
      sent?.askId === entry.event.id ||
      replied.asks.has(entry.event.id) ||
      (entry.waiting && replied.unknown) ||
      (initialScrollPosition === 'last-reply' && entry.key === initialTargetKey) ||
      (initialScrollPosition === 'last-reply' &&
        entry.ended === 'replaced' &&
        expandFromIndex !== null &&
        visibleIndex >= expandFromIndex)
    const foldedSummary = botItemFoldedAskSummary(effective, { keepExpanded })
    if (foldedSummary) {
      return (
        <View
          key={entry.key}
          ref={(node) => {
            if (node) {
              entryNodes.current.set(entry.key, node)
            } else {
              entryNodes.current.delete(entry.key)
            }
          }}
        >
          <MobileBotItemFoldedAskCard
            summary={foldedSummary}
            at={entry.at}
            onExpand={() => expandAsk(entry.key)}
          />
        </View>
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
            entryNodes.current.set(entry.key, node)
          } else {
            cards.current.delete(entry.key)
            entryNodes.current.delete(entry.key)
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
          onExpandEarlier?.()
          openEarlier()
          onLoadEarlier()
        }
      : null
  return (
    <View>
      {earlierFolded ? (
        <Pressable
          testID="bot-item-show-earlier"
          accessibilityRole="button"
          accessibilityState={{ expanded: false }}
          onPress={() => {
            onExpandEarlier?.()
            openEarlier()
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
