// The message box answering one of the bot's questions: a strip over it says which, and what you send
// goes to that question instead of into the chat.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Pressable, Text, View, type TextInputInstance } from 'react-native'
import { X } from 'lucide-react-native'
import { isTuiAgent } from '../../../../../../src/shared/agent-launch/catalog/tui-agent-config'
import { sentBotItemCommentSkills } from '../../../../../../src/shared/bots/items/bot-item-comment-skills'
import type { BotItemCommentSkill } from '../../../../../../src/shared/bots/items/bot-items'
import { MAX_SKILL_REFS } from '../../../../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import type { MobileNativeChatSendIntent } from '../../composer/delivery/mobile-native-chat-send'
import {
  flushNeedsYouAnswers,
  forgetHeldAnswerFailure,
  needsYouQuestionKey,
  useSendHeldBeforeLeaving
} from '../../../../bots/items/needs-you-held-answers'
import { Presence } from '../../../../components/motion/AutoHeight'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { triggerError } from '../../../../platform/haptics/haptics'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { chatMetaType } from '../messages/mobile-native-chat-message-styles'
import {
  clearMobileNativeChatDraftForSend,
  readMobileNativeChatDraftEditGeneration,
  readMobileNativeChatPickedSkills,
  readMobileNativeChatDraftText,
  useMobileNativeChatDraftHasText
} from '../../composer/drafts/mobile-native-chat-draft-store'
import {
  answerInMobileNativeChatBox,
  readMobileNativeChatDraft
} from '../../composer/drafts/mobile-native-chat-draft-table'
import { randomV4Uuid } from '../../../../platform/random-v4-uuid'
import { useMobileBotQuestion } from './mobile-bot-question-reads'
import {
  mobileNativeChatDraftDestination,
  type MobileNativeChatDraftDestination
} from '../../composer/drafts/mobile-native-chat-draft-inputs'
import { useMobileBotCardHost } from '../bot-cards/mobile-bot-card-host'
import {
  goesToMobileChat,
  sameMobileBotQuestion,
  type MobileBotQuestionAnswering,
  type MobileBotQuestionAnsweringControl
} from './mobile-bot-question-answering'
import {
  mobileBotQuestionRequestId,
  sendMobileBotQuestionAnswer,
  useMobileBotQuestionSupport
} from './mobile-bot-question-send'

type MobileNativeChatSend = (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>

const draftOf = ({ hostKey, uid, questionId }: MobileBotQuestionAnswering): string =>
  [hostKey, uid, questionId].join('\0')

type Attempt = {
  question: MobileBotQuestionAnswering
  text: string
  id: string
  destination: MobileNativeChatDraftDestination | null
  /** The draft it was sent from, as it was then. */
  draft: string
  edits: number
  typed: string
}

/** Empties the draft the answer came from: not what was typed since, nor in a chat opened since under the
 *  same name. */
function clearSent({ destination, edits, typed, draft }: Attempt): void {
  if (destination !== null) {
    clearMobileNativeChatDraftForSend(destination, edits, typed, draft)
  }
}

export function useMobileBotQuestionAnswering(
  send: MobileNativeChatSend,
  {
    scope,
    agent,
    draftKey,
    inputRef,
    hasAttachments,
    dictating
  }: {
    /** The chat on screen: another one's question never takes this one's words. */
    scope: string
    agent: string | null | undefined
    /** The message box's own text, which an answer empties once it is taken. */
    draftKey: string | null
    inputRef: RefObject<TextInputInstance | null> | undefined
    hasAttachments: boolean
    /** Words on their way to the box: it stays the answer's until they are in. */
    dictating: boolean
  },
  /** The message box is on screen; a prompt can stand in its place. */
  boxShown: boolean
): {
  control: MobileBotQuestionAnsweringControl
  strip: React.JSX.Element
  placeholder: string | null
  send: MobileNativeChatSend
} {
  const t = useMobileTranslation()
  const host = useMobileBotCardHost()
  const support = useMobileBotQuestionSupport()
  const [held, setHeld] = useState<(MobileBotQuestionAnswering & { scope: string }) | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  if (held && held.scope !== scope) {
    // Leaving the chat ends it, so coming back never answers by surprise.
    setHeld(null)
    setError(null)
  }
  // Ready answers its cards hold go with the chat: the page can close before their Undo has passed.
  useSendHeldBeforeLeaving(true)
  useEffect(() => () => void flushNeedsYouAnswers(true), [scope])
  const answering = held?.scope === scope ? held : null
  const answeringKey = answering && draftOf(answering)
  // Its words and the chat's never share a draft, however answering ends.
  useLayoutEffect(
    () =>
      draftKey && answeringKey ? answerInMobileNativeChatBox(draftKey, answeringKey) : undefined,
    [draftKey, answeringKey]
  )
  // Answered on another device, it lets an empty box go.
  const live = useMobileBotQuestion({
    client: answering ? (host?.client ?? null) : null,
    hostKey: answering?.hostKey ?? '',
    botId: answering?.botId ?? null,
    uid: answering?.uid ?? '',
    questionId: answering?.questionId
  })
  const typing = useMobileNativeChatDraftHasText(draftKey)
  const attempt = useRef<Attempt | null>(null)
  const settled = answering !== null && live.read && live.kind !== 'open' && !sending
  const answers = live.kind === 'answered' ? live.answers : null
  if (settled && !typing && !dictating) {
    setHeld(null)
    setError(null)
  }
  useEffect(() => {
    const sent = attempt.current
    if (
      settled &&
      sent !== null &&
      sameMobileBotQuestion(sent.question, answering) &&
      answers?.some(
        ({ requestId }) =>
          requestId === mobileBotQuestionRequestId(sent.question.questionId, sent.id)
      )
    ) {
      // It arrived; only the reply to its send was lost.
      attempt.current = null
      clearSent(sent)
    }
  }, [settled, answering, answers])
  const shown = useRef(answering)
  useLayoutEffect(() => {
    shown.current = answering
  }, [answering])
  const control = useMemo<MobileBotQuestionAnsweringControl>(
    () => ({
      answering,
      boxShown,
      start: (question) => {
        setError(null)
        setHeld({ ...question, scope })
        // In the tap itself: iOS opens the keyboard only then.
        inputRef?.current?.focus()
      },
      stop: (question) =>
        setHeld((now) => (now && sameMobileBotQuestion(now, question) ? null : now))
    }),
    [answering, boxShown, scope, inputRef]
  )
  const stop = (): void => {
    setError(null)
    setHeld(null)
  }
  return {
    control,
    placeholder: answering ? t('chat.question.typeAnswer', 'Type your answer') : null,
    strip: (
      <Presence>
        {answering ? (
          <AnsweringStrip
            question={answering.question}
            error={
              settled
                ? t(
                    'chat.question.noLongerOpen',
                    'This no longer needs an answer. Close this to go back to the chat.'
                  )
                : error
            }
            onClose={stop}
          />
        ) : null}
      </Presence>
    ),
    send: async (text, intent) => {
      // An answer still waiting out its Undo was given before these words.
      void flushNeedsYouAnswers(true)
      const picked = draftKey === null ? [] : readMobileNativeChatPickedSkills(draftKey)
      if (goesToMobileChat(text, intent, agent, picked)) {
        return send(text, intent)
      }
      if (!answering) {
        return send(text, intent)
      }
      if (hasAttachments || !text.trim()) {
        // Never sent somewhere other than the strip says.
        setError(
          t(
            'chat.question.wordsOnly',
            'An answer here is words only. Close this to send files to the chat.'
          )
        )
        return false
      }
      let skills: BotItemCommentSkill[]
      try {
        skills =
          isTuiAgent(agent) && support?.skills ? sentBotItemCommentSkills(text, picked, agent) : []
      } catch {
        setError(
          t(
            'bots.items.skillLimit',
            'Message not sent. Keep at most {{limit}} selected skill files and try again.',
            { limit: MAX_SKILL_REFS }
          )
        )
        return false
      }
      setError(null)
      forgetHeldAnswerFailure(needsYouQuestionKey(answering.uid, answering.questionId))
      const destination = draftKey === null ? null : mobileNativeChatDraftDestination(draftKey)
      const last = attempt.current
      const again =
        last !== null && last.text === text && sameMobileBotQuestion(last.question, answering)
      const once = again ? last.id : randomV4Uuid()
      const sent: Attempt = {
        question: answering,
        text,
        id: once,
        draft: draftOf(answering),
        destination,
        edits: draftKey === null ? 0 : readMobileNativeChatDraftEditGeneration(draftKey),
        typed: draftKey === null ? '' : readMobileNativeChatDraftText(draftKey)
      }
      attempt.current = sent
      setSending(true)
      const failed = await sendMobileBotQuestionAnswer({
        client: host?.client ?? null,
        target: answering,
        text,
        skills,
        once,
        again,
        requestIds: support?.requestIds === true,
        hostName: host?.hostLabel ?? '',
        t
      }).catch(() => t('chat.question.notSent', 'Couldn’t send your answer. Try again.'))
      setSending(false)
      if (failed) {
        triggerError()
        // Another chat or question may hold the box by now.
        if (shown.current === answering) {
          setError(failed)
        }
        return false
      }
      attempt.current = null
      clearSent(sent)
      // Words typed since the send stay under the strip that names their question.
      if (draftKey === null || !readMobileNativeChatDraft(draftKey, sent.draft)?.text.trim()) {
        control.stop(answering)
      }
      return true
    }
  }
}

function AnsweringStrip({
  question,
  error,
  onClose
}: {
  question: string
  error: string | null
  onClose: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return (
    <View testID="bot-question-answering" accessibilityLiveRegion="polite" style={styles.strip}>
      <Text
        numberOfLines={error ? 3 : 1}
        style={[styles.words, chatMetaType(1), error !== null && styles.error]}
      >
        {error ?? t('chat.question.answering', 'Answering “{{question}}”', { question })}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('chat.question.stopAnswering', 'Stop answering')}
        hitSlop={6}
        onPress={onClose}
        style={({ pressed }) => [styles.close, pressed && pressedStyle]}
      >
        <X size={16} strokeWidth={2} color={colors.textMuted} />
      </Pressable>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  strip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 32,
    // Lines up with the words in the message box under it.
    paddingLeft: spacing.xxl,
    paddingRight: spacing.lg
  },
  words: { flex: 1, color: colors.textMuted },
  error: { color: colors.statusRed },
  close: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }
}))
