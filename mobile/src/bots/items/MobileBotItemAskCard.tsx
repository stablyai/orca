// The item's waiting ask in chat's own answer card, docked where the comment box is: each open question
// with its options (detail, Recommended, pick several where the agent asked so), Other… for your own
// words, one question at a time when there are several. One question with one answer to pick takes it in a
// tap, with Undo. Several post as one comment naming the ask, so the agent wakes once; lines left
// unanswered close as skipped. Not now folds it to the chat's strip.
import { useContext, useEffect, useState } from 'react'
import { Alert, Keyboard, Pressable, Text, View } from 'react-native'
import { ChevronUp } from 'lucide-react-native'
import {
  botItemQuestionLine,
  type BotItemQuestionShape
} from '../../../../src/shared/bots/items/bot-item-ask'
import { botItemAnswersText } from '../../../../src/shared/bots/items/bot-item-answer-lines'
import { botItemWaitingAsk } from '../../../../src/shared/bots/items/bot-item-question-answers'
import {
  BOT_ITEM_LIMITS,
  type BotItem,
  type BotItemEvent
} from '../../../../src/shared/bots/items/bot-items'
import type { AskAnswerSelection } from '../../../../src/shared/native-chat/input/questions/native-chat-ask-answer'
import type { AskPrompt } from '../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileNativeChatAsk } from '../../session/native-chat/input/prompts/MobileNativeChatAsk'
import type { MobileNativeChatCollapsedPrompt } from '../../session/native-chat/input/prompts/MobileNativeChatPromptStrip'
import {
  setMobileComposerFocused,
  useMobileComposerFocused
} from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { useMobilePromptTypingDeferral } from '../../session/native-chat/input/prompts/use-mobile-prompt-typing-deferral'
import { MobileDictationHostContext } from '../../dictation/mobile-dictation-host-context'
import { BotItemCommentMicContext } from './bot-item-comment-mic'
import { MobileBotAnsweredLine } from './MobileBotAnsweredLine'
import type { HeldAnswer } from './needs-you-held-answers'
import {
  botItemAnswerEditors,
  captureBotItemAnswer,
  readBotItemAskCardDraft,
  retireBotItemAskCardDraft,
  saveBotItemAskCardDraft
} from './bot-item-ask-card-drafts'
import { botItemHeldAnswersLimitNotice } from './bot-item-held-answers-notice'

type OpenAsk = { askId: string; shape: BotItemQuestionShape; open: number[] }

// The answer box opens two lines tall under the question, not chat's three, and grows to the usual seven.
const ANSWER_LINES = { min: 2, max: 7 }

/** The collapsed question as an inset card matching the comment box below it. */
export function MobileBotItemAskStrip({
  prompt
}: {
  prompt: MobileNativeChatCollapsedPrompt
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stripStylesSheet)
  const t = useMobileTranslation()
  return (
    <Pressable
      testID="bot-item-prompt-strip"
      accessibilityRole="button"
      accessibilityLabel={`${t('chat.promptStrip.expand', 'Expand')}: ${prompt.title}`}
      accessibilityState={{ expanded: false }}
      onPress={prompt.expand}
      style={({ pressed }) => [styles.card, styles.strip, pressed && pressedStyle]}
    >
      <Text style={styles.stripTitle} numberOfLines={2} ellipsizeMode="tail">
        {prompt.title}
      </Text>
      <ChevronUp size={16} color={colors.textMuted} />
    </Pressable>
  )
}

/** A ready answer picked here, in the card's place until the item's activity shows it. */
export function MobileBotItemAnsweredStrip({ answer }: { answer: HeldAnswer }): React.JSX.Element {
  const styles = useThemedStyles(stripStylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.card} accessibilityLiveRegion="polite">
      <MobileBotAnsweredLine
        says={t('bots.needs.sent', 'Sent “{{answer}}”', { answer: answer.text })}
        undo={answer.undo}
      />
    </View>
  )
}

const stripStylesSheet = themedStyleSheet((colors) => ({
  strip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm
  },
  card: {
    marginTop: spacing.sm,
    borderRadius: radii.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.sheetGroup
  },
  stripTitle: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    lineHeight: 20,
    fontWeight: '600'
  }
}))

/** The waiting ask's lines no comment answered yet; the item's own copy of its question stands in until
 *  its event is read. */
export function botItemOpenAsk(item: BotItem, events: readonly BotItemEvent[]): OpenAsk | null {
  const waiting = botItemWaitingAsk(item, events)
  if (waiting) {
    const open = waiting.answers.flatMap((answer, index) => (answer ? [] : [index]))
    return open.length > 0 ? { askId: waiting.askId, shape: waiting.shape, open } : null
  }
  const { question } = item
  const decisions = question?.decisions
  if (
    item.status !== 'needs_you' ||
    !question ||
    !decisions?.length ||
    events.some((event) => event.id === question.eventId)
  ) {
    return null
  }
  return {
    askId: question.eventId,
    shape: { body: '', decisions },
    open: decisions.map((_, index) => index)
  }
}

function askPrompt({ shape, open }: OpenAsk): AskPrompt {
  return {
    questions: open.map((index) => {
      const decision = shape.decisions[index]!
      return {
        question: decision.question,
        multiSelect: decision.multi === true,
        options: decision.replies.map((reply) => ({
          label: reply.label,
          ...(reply.detail ? { description: reply.detail } : {}),
          ...(reply.recommended ? { recommended: true as const } : {})
        }))
      }
    })
  }
}

/** One comment for the card's answers, each line as a quick reply of its ask writes it, and the open
 *  lines it leaves unanswered. */
function answerOf(
  { shape, open }: OpenAsk,
  selections: readonly AskAnswerSelection[]
): { text: string; skipped: number[] } {
  const answers = shape.decisions.map((): string | null => null)
  selections.forEach((selection, at) => {
    const index = open[at]!
    const labels = selection.indices.map((pick) => shape.decisions[index]!.replies[pick]!.label)
    const words = [...labels, selection.other?.trim() ?? ''].filter(Boolean).join(', ')
    answers[index] = words || null
  })
  return {
    // One question takes the words alone, as a quick reply sends them.
    text: shape.decisions.length > 1 ? botItemAnswersText(shape, answers) : (answers[0] ?? ''),
    skipped: open.filter((index) => !answers[index])
  }
}

export function useMobileBotItemAskSlot({
  itemKey,
  ask,
  online,
  replying,
  host,
  send,
  choose,
  commentScope,
  hasDraft = false
}: {
  /** The item on its host, whose card keeps its unsent picks and words when the page closes. */
  itemKey: string
  /** Null while nothing waits. */
  ask: OpenAsk | null
  online: boolean
  /** A reply is on its way: the card stays mounted under the box, so a reply that fails or answers
   *  nothing gives its picks back. */
  replying: boolean
  /** The host's read of the item and the events loaded so far, which retire its kept card; null
   *  until read. */
  host: { item: BotItem; events: readonly BotItemEvent[] } | null
  send: (text: string, answering: { askId: string; skipped: readonly number[] }) => void
  /** The one tap: the answer's label, the comment it posts, and its place among the replies. */
  choose: (label: string, text: string, reply: number) => void
  commentScope?: string | null
  hasDraft?: boolean
}): {
  card: React.JSX.Element | null
  /** The card or its strip stands for the question. */
  askOpen: boolean
  /** The card shows in the comment box's place. */
  askShown: boolean
  /** Not now, offline or dictating: the strip shows in the card's place, which stays mounted. */
  strip: MobileNativeChatCollapsedPrompt | null
  /** Folds the card to its strip, as Not now does. */
  fold: () => void
} {
  const t = useMobileTranslation()
  const [editor] = useState(() => Symbol())
  const [folded, setFolded] = useState<string | null>(null)
  // As chat's card, it waits while dictation runs or lands in the comment box (never when dictating in this card).
  const mic = useContext(BotItemCommentMicContext)
  const dictationHost = useContext(MobileDictationHostContext)
  const askScopePrefix = ask ? `bot-item-ask:${itemKey}:${ask.askId}` : null
  const micBusy = mic?.micActive === true || mic?.micProcessing === true
  const ownerTarget = dictationHost?.owner?.target
  const activeQuestionKey =
    micBusy &&
    askScopePrefix !== null &&
    ownerTarget?.field === 'chat' &&
    ownerTarget.scope.startsWith(`${askScopePrefix}:`)
      ? ownerTarget.scope.slice(askScopePrefix.length + 1)
      : null
  const commentMicBusy = micBusy && activeQuestionKey === null
  const commentFocused = useMobileComposerFocused(commentScope)
  const key = ask?.askId ?? null
  const typingDeferral = useMobilePromptTypingDeferral(
    key,
    commentFocused || hasDraft || commentMicBusy
  )
  const askOpen = ask !== null && !replying
  const hidden = folded === key || typingDeferral.deferred
  const askShown = askOpen && !hidden && online && !commentMicBusy
  useEffect(() => {
    // The card takes the comment box's place: a keyboard up for the box would type into it unseen.
    if (askShown) {
      Keyboard.dismiss()
      setMobileComposerFocused(commentScope, false)
    }
  }, [askShown, commentScope])
  const hostItem = host?.item ?? null
  const hostEvents = host?.events ?? null
  useEffect(() => {
    // Each read: a card kept for a replaced, answered or closed ask goes; the open ask's stays
    // across Back, offline, Not now, a failed Send and history still loading.
    if (hostItem && hostEvents) {
      retireBotItemAskCardDraft(itemKey, hostItem, hostEvents, ask)
    }
  }, [itemKey, hostItem, hostEvents, ask])
  const fold = (): void => setFolded(key)
  if (!ask) {
    return { card: null, askOpen, askShown, strip: null, fold }
  }
  const first = ask.shape.decisions[ask.open[0]!]!
  return {
    askOpen,
    askShown,
    fold,
    strip:
      askOpen && !askShown
        ? {
            title: botItemQuestionLine(first.question),
            expand: () => {
              setFolded(null)
              typingDeferral.expand()
            }
          }
        : null,
    // One card per ask: a line answered elsewhere leaves it, and the other lines keep their picks.
    // Offline it folds, so the comment box says why; its picks stay for when the host is back.
    card: (
      <MobileNativeChatAsk
        key={ask.askId}
        prompt={askPrompt(ask)}
        questionKeys={ask.open.map(String)}
        drafts={{
          editors: botItemAnswerEditors(itemKey, ask.askId),
          saved: readBotItemAskCardDraft(itemKey, ask.askId),
          onChange: (questions) => saveBotItemAskCardDraft(itemKey, ask.askId, questions, editor)
        }}
        answerPending={!online}
        onChoose={(reply) =>
          choose(first.replies[reply]!.label, answerOf(ask, [{ indices: [reply] }]).text, reply)
        }
        onAnswer={async (selections) => {
          const { text, skipped } = answerOf(ask, selections)
          if (!text) {
            return false
          }
          // The host refuses a longer comment, and every Retry with it: the card keeps its picks.
          if (text.length > BOT_ITEM_LIMITS.text) {
            Alert.alert(
              botItemHeldAnswersLimitNotice(t, { kind: 'text', max: BOT_ITEM_LIMITS.text })
            )
            return false
          }
          send(text, { askId: ask.askId, skipped })
          return true
        }}
        onCollapse={fold}
        autoFocus={askShown}
        answerLines={ANSWER_LINES}
        progressLabel={(count, total) =>
          t('bots.items.ask.answeredCount', '{{count}} of {{total}} answered', { count, total })
        }
        dictation={
          mic?.onMicPress && askScopePrefix
            ? {
                mic,
                scopePrefix: askScopePrefix,
                activeQuestionKey,
                disabled: !online,
                captureAway: (question, anchor) =>
                  captureBotItemAnswer(itemKey, ask.askId, question, anchor, editor)
              }
            : null
        }
      />
    )
  }
}
