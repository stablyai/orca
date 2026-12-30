// The bot asked you something. Its ready answers are the buttons; without any, Answer puts you in the
// message box. Answered, the question stays as the bot's words with your answer under it.
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Pressable, Text, View, type Insets } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { stripSentImagePromptMarkers } from '../../../../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import type { BotItemNoteView } from '../../../../../../src/shared/bots/items/bot-item-note'
import { BotChatOpenContext } from '../../../../bots/items/bot-item-open'
import { useShownAfter } from '../../../../components/motion/use-shown-after'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { triggerError } from '../../../../platform/haptics/haptics'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileBotItemCommentImages } from '../../../../bots/items/MobileBotItemCommentAttachments'
import { MobileBotItemImageThumb } from '../../../../bots/items/MobileBotItemImageThumb'
import { MobileBotUndoButton } from '../../../../bots/items/MobileBotAnsweredLine'
import {
  flushNeedsYouAnswers,
  needsYouQuestionKey,
  useHeldAnswer,
  useSendHeldBeforeLeaving,
  type HeldAnswer
} from '../../../../bots/items/needs-you-held-answers'
import { useHoldItemAnswer } from '../../../../bots/items/use-hold-item-answer'
import { MobileNativeChatBotIdentityContext } from '../../mobile-native-chat-bot-identity'
import { useMobileBotCardHost } from '../bot-cards/mobile-bot-card-host'
import { MobileBotQuestionAnsweringContext } from '../bot-questions/mobile-bot-question-answering'
import {
  useMobileBotQuestion,
  type MobileBotQuestionLive
} from '../bot-questions/mobile-bot-question-reads'
import {
  sendMobileBotQuestionAnswer,
  useMobileBotQuestionSupport
} from '../bot-questions/mobile-bot-question-send'
import {
  CHAT_CARD_INSET,
  chatCardQuestionType,
  chatCardTextType
} from '../kit/mobile-native-chat-card-layout'
import { mobileNativeChatAnswerActions } from '../kit/MobileNativeChatAnswerButtons'
import { MobileNativeChatCard } from '../kit/MobileNativeChatCard'
import { MobileNativeChatRowOverlaysContext } from '../message-actions/mobile-native-chat-row-overlays'
import { useMobileNativeChatRowVisible } from '../viewport/mobile-native-chat-row-visibility'
import { botItemsCardFrom, type BotItemsCardRow } from './mobile-native-chat-bot-items-card'
import {
  stylesSheet as messageStylesSheet,
  TRANSCRIPT_CHEVRON_SIZE
} from './mobile-native-chat-message-styles'

/** Unread this long (offline, a slow link), the question offers its page instead. */
const READ_WAIT_MS = 1000
const ANSWERS_SETTLE_MS = 400
const PICTURE = 132
const ANSWERED_PICTURE = 88
/** More ready answers than this and the item's page lists them. */
const MOST_ANSWERS = 5
const SINGLE_LINK_HIT_SLOP: Insets = { top: 4, bottom: 12, left: 8, right: 8 }
const PAIRED_LINK_HIT_SLOP: Insets = { top: 4, bottom: 4, left: 6, right: 6 }
const ANSWERED_LINK_HIT_SLOP: Insets = { top: 4, bottom: 8, left: 8, right: 8 }

export function MobileNativeChatBotItemAskRow({
  row,
  note,
  rowId,
  fontScale,
  open
}: {
  row: BotItemsCardRow
  note: BotItemNoteView
  rowId: string
  fontScale: number
  /** Opens the item on its page; null where nothing can. */
  open: ((itemUid: string) => void) | null
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const host = useMobileBotCardHost()
  const identity = useContext(MobileNativeChatBotIdentityContext)
  const answering = useContext(MobileBotQuestionAnsweringContext)
  const openChat = useContext(BotChatOpenContext)
  const support = useMobileBotQuestionSupport()
  const { imageSource } = useContext(MobileNativeChatRowOverlaysContext)
  const images = row.askPreview?.images?.length ? row.askPreview.images : null
  const visible = useMobileNativeChatRowVisible(images ? rowId : null)
  const [error, setError] = useState<string | null>(null)
  const { uid } = row.item
  const questionId = row.askPreview?.questionId
  const { question, itemTitle, itemContext, chat } = botItemsCardFrom(row, note, t)
  const hostKey = host?.hostKey ?? ''
  const botId = note.owner?.botId ?? identity?.botId ?? null
  const [tried, setTried] = useState<string | null>(null)
  const live = useMobileBotQuestion({
    client: host?.client ?? null,
    hostKey,
    botId,
    uid,
    questionId
  })
  const [only, ...more] = live.kind === 'open' ? (live.decisions ?? []) : []
  const single = only && more.length === 0 && !only.multi ? only : null
  const ready = support && questionId && single ? single.replies : []
  const offers = ready.length > 0 && ready.length <= MOST_ANSWERS
  // Until it is read, and with several questions or one to pick many from, it is answered on the item's page.
  const inBox =
    answering?.boxShown === true &&
    support !== null &&
    questionId !== undefined &&
    single !== null &&
    (offers || ready.length === 0)
  const openItem = open ? () => open(uid) : null
  const readIsLate = useShownAfter(!live.read, READ_WAIT_MS)
  // Ready answers that just took Answer's place let a tap meant for it pass.
  const answersSettled = useShownAfter(offers, ANSWERS_SETTLE_MS)
  const heldKey = needsYouQuestionKey(uid, questionId ?? '')
  const held = useHeldAnswer(heldKey)
  const hold = useHoldItemAnswer()
  useSendHeldBeforeLeaving(held !== null)
  // The chat can close with this card, so what it holds goes then.
  const here = useRef(false)
  const holds = useRef(false)
  useEffect(() => {
    holds.current = held !== null
  })
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
      if (holds.current) {
        void flushNeedsYouAnswers(true)
      }
    }
  }, [])
  const answer = inBox
    ? () => answering.start({ hostKey, botId, uid, questionId, question })
    : openItem
  const send = (label: string, option: number): void => {
    if (!support || !questionId || !answersSettled) {
      return
    }
    setError(null)
    answering?.stop({ hostKey, uid, questionId })
    hold(heldKey, label, async (now) => {
      setTried(label)
      const failed = await sendMobileBotQuestionAnswer({
        client: host?.client ?? null,
        target: { hostKey, uid, questionId },
        text: label,
        once: `option-${option}`,
        again: tried === label,
        now,
        requestIds: support.requestIds,
        hostName: host?.hostLabel ?? '',
        t
      }).catch(() => t('chat.question.notSent', 'Couldn’t send your answer. Try again.'))
      if (failed && here.current) {
        triggerError()
        setError(failed)
        return ''
      }
      return failed
    })
  }
  // What the card leaves out is on the item's page, which also takes the answer.
  const hasMore =
    single !== null &&
    live.kind === 'open' &&
    (live.body.trim() !== '' ||
      single.question.trim().includes('\n') ||
      single.replies.some((reply) => reply.detail))
  const readMore = hasMore && open !== null
  const answers = mobileNativeChatAnswerActions(
    offers
      ? ready.map(({ label, recommended }, option) => ({
          label,
          recommended,
          onPress: () => send(label, option)
        }))
      : [],
    t
  )
  // Only a question another of the bot's chats asked says where it is from.
  const fromChatLabel = chat
    ? t('chat.question.fromChat', 'From {{chat}}', { chat: chat.name })
    : null
  const openOriginChat =
    chat && openChat && (chat.chatId || chat.home) ? () => openChat(chat) : null
  const openOriginChatHint = chat
    ? t('bots.items.menu.openChat', 'Open {{chat}}', { chat: chat.name })
    : undefined
  const openInItemsLabel = t('chat.question.openInItems', 'Open in Items')
  const openInItemsHint = itemTitle ?? undefined
  const settledContext =
    [itemContext, !openOriginChat ? fromChatLabel : null].filter(Boolean).join(' · ') || null
  const cardText =
    [settledContext, readMore ? t('chat.question.readMore', 'Tap to read more') : null]
      .filter(Boolean)
      .join(' · ') || null
  // Inline-answerable cards take taps into the composer or ready answers, so keep a direct item link.
  const showOpenItem = openItem !== null && (inBox || offers) && !readMore
  const showOriginChat = Boolean(openOriginChat && chat && fromChatLabel)
  const showSettledItem = openItem !== null && !(live.kind === 'closed' && live.gone)
  const cardLinks = (showItem: boolean, singleHitSlop: Insets): ReactNode => {
    if (!showOriginChat && !showItem) {
      return null
    }
    const hitSlop = showOriginChat && showItem ? PAIRED_LINK_HIT_SLOP : singleHitSlop
    return (
      <>
        {openOriginChat && chat && fromChatLabel ? (
          <AskCardLink
            label={fromChatLabel}
            hint={openOriginChatHint}
            onPress={openOriginChat}
            fontScale={fontScale}
            hitSlop={hitSlop}
            testID="bot-item-chat-ask-from-chat"
          />
        ) : null}
        {showItem && openItem ? (
          <AskCardLink
            label={openInItemsLabel}
            hint={openInItemsHint}
            onPress={openItem}
            fontScale={fontScale}
            hitSlop={hitSlop}
            testID="bot-item-chat-ask-open-item"
          />
        ) : null}
      </>
    )
  }
  const openLinks = cardLinks(showOpenItem, SINGLE_LINK_HIT_SLOP)
  return (
    <MobileNativeChatCard
      id={row.key}
      title={question}
      question
      text={cardText}
      problem={error ? { tone: 'red', text: error, keepText: true } : null}
      later={{
        label: t('chat.question.saved', 'Question saved in Items'),
        onClose: () => {
          setError(null)
          if (questionId) {
            answering?.stop({ hostKey, uid, questionId })
          }
        }
      }}
      onOpen={readMore ? (openItem ?? undefined) : (answer ?? undefined)}
      onOpenHint={
        inBox && !readMore
          ? t('chat.question.ownWords', 'Answer in your own words')
          : t('bots.items.chat.opensInItems', 'Opens in Items')
      }
      quiet={offers && answers.quiet}
      actions={
        offers
          ? answers.actions
          : [answer && { label: t('chat.question.answer', 'Answer'), onPress: answer }]
      }
      // Ready answers would take Answer's place under a finger.
      actionsUnread={!live.read && !readIsLate && answer !== null}
      settled={
        live.kind === 'open' && !held ? null : (
          <AnsweredQuestion
            {...{ question, live, rowId, fontScale }}
            held={live.kind === 'open' ? held : null}
            itemContext={settledContext}
            links={cardLinks(showSettledItem, ANSWERED_LINK_HIT_SLOP)}
            picture={
              images ? (
                <MobileBotItemImageThumb
                  images={images}
                  source={imageSource ?? null}
                  size={ANSWERED_PICTURE}
                  visible={visible}
                />
              ) : null
            }
          />
        )
      }
      cut={live.first && !held}
      fontScale={fontScale}
      testID="bot-item-chat-ask-row"
    >
      {openLinks ? <View style={[styles.linksRow, styles.cardLinksRow]}>{openLinks}</View> : null}
      {images ? (
        <View style={styles.picture}>
          <MobileBotItemImageThumb
            images={images}
            source={imageSource ?? null}
            size={PICTURE}
            wide
            visible={visible}
          />
        </View>
      ) : null}
    </MobileNativeChatCard>
  )
}

function AskCardLink({
  label,
  hint,
  onPress,
  fontScale,
  hitSlop,
  testID
}: {
  label: string
  hint?: string
  onPress: () => void
  fontScale: number
  hitSlop: Insets
  testID: string
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      hitSlop={hitSlop}
      onPress={onPress}
      style={({ pressed }) => [styles.link, pressed && pressedStyle]}
      testID={testID}
    >
      <Text numberOfLines={1} style={[styles.linkText, chatCardTextType(fontScale)]}>
        {label}
      </Text>
      <ChevronRight
        size={TRANSCRIPT_CHEVRON_SIZE * fontScale}
        strokeWidth={2}
        color={colors.textMuted}
      />
    </Pressable>
  )
}

function AnsweredQuestion({
  question,
  itemContext,
  links,
  picture,
  live,
  held,
  rowId,
  fontScale
}: {
  question: string
  itemContext: string | null
  links: ReactNode
  picture: ReactNode
  live: MobileBotQuestionLive
  /** Picked here, until the host's read has it. */
  held: HeldAnswer | null
  rowId: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const message = useThemedStyles(messageStylesSheet)
  const { imageSource } = useContext(MobileNativeChatRowOverlaysContext)
  const answers = held
    ? [{ key: 'held', text: held.text, images: [] }]
    : live.kind === 'answered'
      ? live.answers
      : []
  const visible = useMobileNativeChatRowVisible(
    answers.some(({ images }) => images.length > 0) ? rowId : null
  )
  return (
    <View testID="bot-item-chat-answered">
      <Text
        selectable={INLINE_TEXT_SELECTION}
        style={[styles.words, chatCardQuestionType(fontScale)]}
      >
        {question}
      </Text>
      {itemContext ? (
        <Text style={[styles.answeredContext, chatCardTextType(fontScale)]}>{itemContext}</Text>
      ) : null}
      {links ? <View style={[styles.linksRow, styles.answeredLinksRow]}>{links}</View> : null}
      {picture ? <View style={styles.answeredPicture}>{picture}</View> : null}
      {answers.map(({ key, text, images }) => {
        const words = stripSentImagePromptMarkers(text, images.length).trim()
        return (
          <View key={key} style={styles.answer}>
            {images.length > 0 ? (
              <MobileBotItemCommentImages
                images={images}
                source={imageSource ?? null}
                inChat
                visible={visible}
              />
            ) : null}
            {words ? (
              <View style={styles.bubble}>
                {held ? <MobileBotUndoButton says={words} undo={held.undo} /> : null}
                <View style={[message.userBubble, styles.bubbleWords]}>
                  <Text
                    selectable={INLINE_TEXT_SELECTION}
                    style={[styles.answerWords, chatCardQuestionType(fontScale)]}
                  >
                    {words}
                  </Text>
                </View>
              </View>
            ) : null}
          </View>
        )
      })}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  linksRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.md,
    rowGap: spacing.sm
  },
  cardLinksRow: { paddingHorizontal: CHAT_CARD_INSET },
  link: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    maxWidth: '100%',
    paddingVertical: spacing.xxs
  },
  linkText: { flexShrink: 1, color: colors.textMuted },
  answeredContext: { marginTop: spacing.xxs, color: colors.textMuted },
  answeredLinksRow: { marginTop: spacing.xxs },
  picture: { marginTop: spacing.md, marginHorizontal: CHAT_CARD_INSET },
  words: { color: colors.chatForegroundStrong },
  answeredPicture: { marginTop: spacing.sm },
  answer: { marginTop: spacing.lg, gap: spacing.sm },
  // Only the words hug the right: the pictures measure the width they are given.
  bubble: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: spacing.sm
  },
  bubbleWords: { flexShrink: 1 },
  answerWords: { color: colors.textPrimary }
}))
