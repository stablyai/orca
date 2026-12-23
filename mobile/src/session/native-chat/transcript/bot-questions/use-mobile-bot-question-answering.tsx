// The message box answering one of the bot's questions: a strip over it says which, and what you send
// goes to that question instead of into the chat.
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Pressable, Text, View, type TextInputInstance } from 'react-native'
import { X } from 'lucide-react-native'
import { isTuiAgent } from '../../../../../../src/shared/agent-launch/catalog/tui-agent-config'
import { sentBotItemCommentSkills } from '../../../../../../src/shared/bots/bot-item-comment-skills'
import type { BotItemCommentSkill } from '../../../../../../src/shared/bots/bot-items'
import { MAX_SKILL_REFS } from '../../../../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import type { MobileNativeChatSendIntent } from '../../composer/delivery/mobile-native-chat-send'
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
  readMobileNativeChatDraftText
} from '../../composer/drafts/mobile-native-chat-draft-store'
import { randomV4Uuid } from '../../../../platform/random-v4-uuid'
import { useMobileBotQuestion } from './mobile-bot-question-reads'
import { mobileNativeChatDraftDestination } from '../../composer/drafts/mobile-native-chat-draft-inputs'
import { useMobileBotCardHost } from '../bot-cards/mobile-bot-card-host'
import {
  goesToMobileChat,
  sameMobileBotQuestion,
  type MobileBotQuestionAnswering,
  type MobileBotQuestionAnsweringControl
} from './mobile-bot-question-answering'
import {
  sendMobileBotQuestionAnswer,
  useMobileBotQuestionSupport
} from './mobile-bot-question-send'

type MobileNativeChatSend = (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>

export function useMobileBotQuestionAnswering(
  send: MobileNativeChatSend,
  {
    scope,
    agent,
    draftKey,
    inputRef,
    hasAttachments
  }: {
    /** The chat on screen: another one's question never takes this one's words. */
    scope: string
    agent: string | null | undefined
    /** The message box's own text, which an answer empties once it is taken. */
    draftKey: string | null
    inputRef: RefObject<TextInputInstance | null> | undefined
    hasAttachments: boolean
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
  const answering = held?.scope === scope ? held : null
  // Answered on another device, it lets the box go.
  const live = useMobileBotQuestion({
    client: answering ? (host?.client ?? null) : null,
    hostKey: answering?.hostKey ?? '',
    botId: answering?.botId ?? null,
    uid: answering?.uid ?? '',
    questionId: answering?.questionId
  })
  if (answering && live.read && live.kind !== 'open' && !sending) {
    setHeld(null)
    setError(null)
  }
  const attempt = useRef<{ question: MobileBotQuestionAnswering; text: string; id: string } | null>(
    null
  )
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
          <AnsweringStrip question={answering.question} error={error} onClose={stop} />
        ) : null}
      </Presence>
    ),
    send: async (text, intent) => {
      const picked = draftKey === null ? [] : readMobileNativeChatPickedSkills(draftKey)
      if (goesToMobileChat(text, intent, agent)) {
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
      const destination = draftKey === null ? null : mobileNativeChatDraftDestination(draftKey)
      const last = attempt.current
      const again =
        last !== null && last.text === text && sameMobileBotQuestion(last.question, answering)
      const once = again ? last.id : randomV4Uuid()
      attempt.current = { question: answering, text, id: once }
      setSending(true)
      const edits = draftKey === null ? 0 : readMobileNativeChatDraftEditGeneration(draftKey)
      const typed = draftKey === null ? '' : readMobileNativeChatDraftText(draftKey)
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
      if (destination !== null) {
        // Not what was typed since, nor in a chat opened since under the same name.
        clearMobileNativeChatDraftForSend(destination, edits, typed)
      }
      control.stop(answering)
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
