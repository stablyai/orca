// One comment in an item's Activity, on its own card: a face, who and when on one line, the reply it
// quotes, its words at the body size with its images and files, a question's lines, and for a comment
// sent from the box that didn't reach the host, Not sent · Retry · Discard.
import { useEffect, useRef, type Ref } from 'react'
import { Animated, StyleSheet, type HostInstance } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import type { BotItemActivityEntry } from '../../../../src/shared/bots/bot-item-activity'
import { botItemActorName } from '../../../../src/shared/bots/bot-item-actor-name'
import { botItemQuestionShape } from '../../../../src/shared/bots/bot-item-ask'
import type { BotItem, BotItemEvent } from '../../../../src/shared/bots/bot-items'
import type { Bot } from '../../../../src/shared/bot-types'
import type { BotItemSentAnswers } from '../../../../src/shared/bots/use-bot-item-question-steps'
import { MobileBotAvatar } from '../MobileBotAvatar'
import type { MobileBotAvatarSource } from '../host-bot-row-facts'
import { MobileNativeChatMarkdown } from '../../session/native-chat/transcript/message-content/MobileNativeChatMarkdown'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { INLINE_TEXT_SELECTION } from '../../platform/text-selection/inline-text-selection'
import { Avatar } from '../../ui/components/Avatar'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { MobileBotTextButton } from '../MobileBotTextButton'
import {
  mobileBotItemCommentWords,
  MobileBotItemCommentAttachments,
  type MobileBotItemAttachmentSource
} from './MobileBotItemCommentAttachments'
import { MobileBotItemQuestionLines } from './MobileBotItemQuestionLines'
import { MobileBotItemReplyQuote } from './MobileBotItemReplyQuote'
import { useBotItemProse } from './bot-item-prose-scale'
import { useMobileMessageTime } from '../../session/native-chat/transcript/messages/use-mobile-message-time'

const FACE = 24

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
  const { actor } = event
  if (actor.kind === 'bot' && actor.botId === item.owner.botId) {
    return <MobileBotAvatar avatar={botAvatar} size={FACE} />
  }
  // People are circles: you your mark, anyone else their initial.
  return actor.kind === 'owner' ? <Avatar size={FACE} /> : <Avatar size={FACE} name={name} />
}

export function MobileBotItemCommentCard({
  viewer,
  item,
  entry,
  attachments,
  botAvatar,
  failed,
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
  /** A comment sent from the box that didn't reach the host; no Retry when it may have. */
  failed?: { retry: (() => void) | null; discard: () => void }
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
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { event, replyTo, waiting } = entry
  const time = useMobileMessageTime()
  const prose = useBotItemProse()
  const shape = botItemQuestionShape(event.data)
  const text = mobileBotItemCommentWords({ ...event.data, text: entry.beside ?? shape.body })
  const name = botItemActorName(event, item, t, viewer)
  return (
    // As wide as the Status and Chat group, its words on the rows' inset, so they line up with the row
    // titles and the Activity header. Event lines sit outside cards.
    <View ref={ref} className="my-1.5 rounded-lg bg-card p-4">
      {flash ? <CommentFlash key={flash.at} still={flash.still} end={flash.end} /> : null}
      <View className="min-w-0 flex-1 gap-2">
        <View className="flex-row items-center gap-2">
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            pointerEvents="none"
          >
            <CommentFace event={event} item={item} name={name} botAvatar={botAvatar} />
          </View>
          {/* The time right after the name, on its baseline; a long name gives way first. */}
          <View className="min-w-0 flex-1 flex-row items-baseline gap-1">
            <Text variant="headline" className="shrink" numberOfLines={1}>
              {name}
            </Text>
            {/* Its own text, spaced by the row's gap: a space inside would land on the wrong side in RTL. */}
            <Text
              variant="footnote"
              tone="muted"
              className="shrink-0"
              accessibilityElementsHidden
              importantForAccessibility="no"
            >
              ·
            </Text>
            <Text
              variant="footnote"
              tone="muted"
              className="shrink-0"
              accessibilityLabel={time.full(event.at)}
            >
              {time.label(event.at)}
            </Text>
          </View>
        </View>
        {replyTo ? (
          <MobileBotItemReplyQuote text={replyTo.text} onShowQuestion={onShowQuestion ?? null} />
        ) : null}
        <MobileBotItemCommentAttachments data={event.data} {...attachments}>
          {text.trim() ? (
            <MobileNativeChatMarkdown
              content={text}
              rangeSelectable={INLINE_TEXT_SELECTION}
              textScale={prose.textScale}
              lineSpacing={prose.lineSpacing}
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
        {failed ? (
          <View className="mt-1 flex-row items-center gap-2">
            <Icon icon={CircleAlert} size={16} color={colors.dangerText} />
            <Text variant="footnote" tone="danger" className="shrink">
              {failed.retry
                ? t('bots.items.activity.notSent', 'Not sent.')
                : t('bots.items.activity.mayHaveArrived', 'May have arrived.')}
            </Text>
            {failed.retry ? (
              <MobileBotTextButton
                label={t('bots.items.activity.retry', 'Retry')}
                onPress={failed.retry}
                accent
              />
            ) : null}
            <MobileBotTextButton
              label={t('bots.items.activity.discard', 'Discard')}
              onPress={failed.discard}
            />
          </View>
        ) : null}
      </View>
    </View>
  )
}

// The desktop's: held, then easing out; with reduced motion it holds a little longer and goes at once.
const FLASH_HOLD_MS = 1200
const FLASH_FADE_MS = 600
const FLASH_STILL_MS = 1600

/** The desktop's ring and tint, under the card's content. */
function CommentFlash({ still, end }: { still: boolean; end: () => void }) {
  const colors = useUiColors()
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
  return (
    <View pointerEvents="none" className="absolute inset-0 overflow-hidden rounded-lg">
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.fill, opacity }]} />
    </View>
  )
}
