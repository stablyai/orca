// One comment in an item's Activity, on its own card: a face, who and when on one line, the reply it
// quotes, its words at the body size with its images and files, a question's lines, and for a comment
// sent from the box, Sending… while it's on its way and Not sent · Retry · Discard if it didn't arrive.
import { useEffect, useMemo, useRef, useState, type Ref } from 'react'
import { Animated, Pressable, Text, View, type HostInstance } from 'react-native'
import { CircleAlert, UserRound } from 'lucide-react-native'
import type { BotItemActivityEntry } from '../../../../src/shared/bots/bot-item-activity'
import {
  botItemActorName,
  showsBotItemSenderHeader
} from '../../../../src/shared/bots/bot-item-actor-name'
import { botItemQuestionShape } from '../../../../src/shared/bots/bot-item-ask'
import { botItemCommentFiles } from '../../../../src/shared/bots/bot-item-comment-files'
import type { BotItem, BotItemEvent } from '../../../../src/shared/bots/bot-items'
import type { Bot } from '../../../../src/shared/bot-types'
import { botInitial } from '../../../../src/shared/bots/bot-avatar-fallback'
import {
  createBotItemSendingCueHook,
  type BotItemPendingCommentNotice
} from '../../../../src/shared/bots/bot-item-pending-comment-row'
import type { BotItemSentAnswers } from '../../../../src/shared/bots/use-bot-item-question-steps'
import { PrCommentAvatar } from '../../source-control/review/pull-request/comments/PrCommentAvatar'
import { MobileBotAvatar } from '../MobileBotAvatar'
import type { MobileBotAvatarSource } from '../host-bot-row-facts'
import { MobileNativeChatMarkdown } from '../../session/native-chat/transcript/message-content/MobileNativeChatMarkdown'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../platform/text-selection/inline-text-selection'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import {
  mobileBotItemCommentWords,
  MobileBotItemCommentAttachments,
  type MobileBotItemAttachmentSource
} from './MobileBotItemCommentAttachments'
import { MobileBotItemQuestionLines } from './MobileBotItemQuestionLines'
import { MobileBotItemReplyQuote } from './MobileBotItemReplyQuote'
import { useBotItemProse } from './bot-item-prose-scale'
import {
  useMobileBotItemVisualRenderer,
  type MobileBotItemVisualSource
} from './MobileBotItemVisual'
import { useMobileMessageTime } from '../../session/native-chat/transcript/messages/use-mobile-message-time'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

const ICON = 13
const FACE = 24
// Two cards sit this far apart: half of it each side.
const CARD_GAP = spacing.md

/** Who wrote it, as the desktop's comment draws them: the item's bot its picture, you your mark, anyone
 *  else their initial. */
function CommentFace({
  event,
  item,
  name,
  botAvatar
}: {
  event: BotItemEvent
  item: BotItem
  name: string
  botAvatar: MobileBotAvatarSource
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { actor } = event
  if (!showsBotItemSenderHeader(actor)) {
    return null
  }
  if (actor.kind === 'bot' && actor.botId === item.owner.botId) {
    return <MobileBotAvatar avatar={botAvatar} size={FACE} circular />
  }
  if (actor.kind === 'owner') {
    return (
      <View style={styles.ownFace}>
        <UserRound size={14} color={colors.textSecondary} strokeWidth={2.2} />
      </View>
    )
  }
  return <PrCommentAvatar login={name} label={botInitial(name)} size={FACE} />
}

export function MobileBotItemCommentCard({
  viewer,
  item,
  entry,
  attachments,
  botAvatar,
  notice,
  onRetry,
  onDiscard,
  ref,
  onShowQuestion,
  onShowLive,
  flash,
  sent,
  asking = false
}: {
  /** The bot as this phone has it: a teammate's copy names who is looking. */
  viewer: Pick<Bot, 'shareViewer'>
  item: BotItem
  entry: Pick<Extract<BotItemActivityEntry, { kind: 'comment' }>, 'event' | 'replyTo' | 'waiting'> &
    Partial<
      Pick<
        Extract<BotItemActivityEntry, { kind: 'comment' }>,
        'answers' | 'byOrder' | 'ended' | 'beside'
      >
    >
  attachments: MobileBotItemAttachmentSource
  /** The item's bot's picture, beside its own comments. */
  botAvatar: MobileBotAvatarSource
  notice?: BotItemPendingCommentNotice | null
  onRetry?: () => void
  onDiscard?: () => void
  ref?: Ref<HostInstance>
  /** Its quote's tap; null while the question isn't in the Activity read so far. */
  onShowQuestion?: (() => void) | null
  /** Replaced: shows the ask that waits now; null when none waits. */
  onShowLive?: (() => void) | null
  /** Shown from a reply's quote: a brief highlight, again for each new `at`; `end` stays the same. */
  flash?: { at: number; still: boolean; end: () => void }
  /** Answers just posted as one comment, shown on their question's lines. */
  sent?: BotItemSentAnswers | null
  /** The docked answer card asks this comment's open lines now. */
  asking?: boolean
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { event, replyTo, waiting } = entry
  const time = useMobileMessageTime()
  const prose = useBotItemProse()
  const shape = botItemQuestionShape(event.data)
  const text = mobileBotItemCommentWords({ ...event.data, text: entry.beside ?? shape.body })
  const { files } = botItemCommentFiles(typeof event.data.text === 'string' ? event.data.text : '')
  const filesKey = files.join('\0')
  // Only bot/agent comments render inline visuals; owner-authored comments never do.
  const visualClient = event.actor.kind !== 'owner' ? attachments.client : null
  const visualSessionId = item.chat.gone ? null : item.chat.id
  const visualSource = useMemo<MobileBotItemVisualSource | null>(
    () =>
      visualClient
        ? {
            client: visualClient,
            sessionId: visualSessionId,
            files: filesKey ? filesKey.split('\0') : []
          }
        : null,
    [filesKey, visualClient, visualSessionId]
  )
  const renderVisual = useMobileBotItemVisualRenderer(visualSource)
  const showSender = showsBotItemSenderHeader(event.actor)
  const name = showSender ? botItemActorName(event, item, t, viewer) : undefined
  return (
    <View ref={ref} style={[styles.card, !showSender && styles.systemRow]}>
      {flash ? <CommentFlash key={flash.at} still={flash.still} end={flash.end} /> : null}
      <View style={styles.body}>
        {showSender && name !== undefined ? (
          <View style={styles.head}>
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              pointerEvents="none"
            >
              <CommentFace event={event} item={item} name={name} botAvatar={botAvatar} />
            </View>
            {/* The time right after the name, on its baseline; a long name gives way first. */}
            <View style={styles.byline}>
              <Text style={styles.author} numberOfLines={1}>
                {name}
              </Text>
              {/* Its own text, spaced by the row's gap: a space inside would land on the wrong side in RTL. */}
              <Text style={styles.meta} accessibilityElementsHidden importantForAccessibility="no">
                ·
              </Text>
              <Text style={styles.meta} accessibilityLabel={time.full(event.at)}>
                {time.label(event.at)}
              </Text>
            </View>
          </View>
        ) : null}
        {replyTo ? (
          <MobileBotItemReplyQuote text={replyTo.text} onShowQuestion={onShowQuestion ?? null} />
        ) : null}
        <MobileBotItemCommentAttachments
          data={event.data}
          {...attachments}
          fontScale={prose.fontScale}
        >
          {text.trim() ? (
            <MobileNativeChatMarkdown
              content={text}
              rangeSelectable={INLINE_TEXT_SELECTION}
              textScale={prose.textScale}
              lineSpacing={prose.lineSpacing}
              renderVisual={renderVisual}
            />
          ) : null}
        </MobileBotItemCommentAttachments>
        {shape.decisions.length > 0 ? (
          <MobileBotItemQuestionLines
            shape={shape}
            askId={event.id}
            waiting={waiting}
            answers={entry.answers}
            byOrder={entry.byOrder}
            ended={entry.ended}
            onShowLive={onShowLive ?? undefined}
            sent={sent}
            asking={asking}
          />
        ) : null}
        {notice?.kind === 'sending' ? (
          <SendingNote key={notice.showAt} showAt={notice.showAt} />
        ) : null}
        {notice?.kind === 'failure' ? (
          <View style={styles.failed}>
            <CircleAlert size={ICON} color={colors.statusRed} />
            <Text style={[styles.line, styles.notSent]}>
              {notice.canRetry
                ? t('bots.items.activity.notSent', 'Not sent.')
                : t('bots.items.activity.mayHaveArrived', 'May have arrived.')}
            </Text>
            {notice.canRetry ? (
              <Pressable onPress={onRetry} accessibilityRole="button" hitSlop={8}>
                <Text style={[styles.line, styles.retry]}>
                  {t('bots.items.activity.retry', 'Retry')}
                </Text>
              </Pressable>
            ) : null}
            <Pressable onPress={onDiscard} accessibilityRole="button" hitSlop={8}>
              <Text style={styles.line}>{t('bots.items.activity.discard', 'Discard')}</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
      {!showSender ? (
        <Text style={styles.meta} accessibilityLabel={time.full(event.at)}>
          {time.label(event.at)}
        </Text>
      ) : null}
    </View>
  )
}

const useBotItemSendingCue = createBotItemSendingCueHook({ useEffect, useState })

function SendingNote({ showAt }: { showAt: number }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return useBotItemSendingCue(showAt) ? (
    <Text style={styles.line} accessibilityLiveRegion="polite">
      {t('bots.items.ask.sending', 'Sending…')}
    </Text>
  ) : null
}

// The desktop's: held, then easing out; with reduced motion it holds a little longer and goes at once.
const FLASH_HOLD_MS = 1200
const FLASH_FADE_MS = 600
const FLASH_STILL_MS = 1600

/** The desktop's ring and tint, under the card's content. */
function CommentFlash({ still, end }: { still: boolean; end: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  const opacity = useRef(new Animated.Value(1)).current
  useEffect(() => {
    const run = still
      ? Animated.delay(FLASH_STILL_MS)
      : Animated.sequence([
          Animated.delay(FLASH_HOLD_MS),
          Animated.timing(opacity, { toValue: 0, duration: FLASH_FADE_MS, useNativeDriver: true })
        ])
    run.start(({ finished }) => {
      if (finished) {
        end()
      }
    })
    return () => run.stop()
  }, [opacity, still, end])
  return <Animated.View pointerEvents="none" style={[styles.flash, { opacity }]} />
}

// A card as wide as the Status and Chat group, on its fill and curve; its words on the rows' inset, so they
// line up with the row titles and the Activity header. Event lines sit outside cards.
const stylesSheet = themedStyleSheet((colors) => ({
  flash: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: radii.surface,
    backgroundColor: colors.translucentFill
  },
  card: {
    marginVertical: CARD_GAP / 2,
    paddingVertical: spacing.md,
    paddingHorizontal: LIST_ROW_PADDING,
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup
  },
  body: { flex: 1, minWidth: 0, gap: spacing.sm },
  systemRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  byline: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.xs
  },
  ownFace: {
    width: FACE,
    height: FACE,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  author: { ...type.rowTitle, flexShrink: 1, fontWeight: '600', color: colors.textPrimary },
  failed: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.xs
  },
  notSent: { color: colors.statusRed },
  retry: { fontWeight: '600', color: colors.textPrimary },
  line: { ...type.footnote, color: colors.textMuted },
  meta: { ...type.meta, flexShrink: 0, color: colors.textMuted }
}))
