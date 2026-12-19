import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore
} from 'react'
import { Platform } from 'react-native'
import { quietBotAnswerBlocks } from '../../../../../../src/shared/bot-quiet-result'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { useMobileNativeChatBotAnswers } from '../../mobile-native-chat-bot-identity'
import { MobileNativeChatQuietTurnContext } from '../message-content/MobileNativeChatAnswerProse'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'
import { replyLongPressSelectsText } from './mobile-native-chat-reply-selection'

const NO_SUBSCRIBE = () => () => {}
const NOT_OFFERED = () => false

/** The row's long press: undefined where it selects the reply's text and the selection tab's ⋯ opens the sheet. */
export function useMobileNativeChatReplyLongPress({
  message,
  fromAgent,
  prose,
  growing,
  rewindable
}: {
  message: NativeChatMessage
  fromAgent: boolean
  prose: NativeChatBlock[]
  growing: boolean
  rewindable?: true
}): (() => void) | undefined {
  const { replyActions, openActions } = useContext(MobileNativeChatRowOverlaysContext)
  // A ref keeps the memoized Markdown context stable as the message streams.
  const pressedMessage = useRef(message)
  useLayoutEffect(() => {
    pressedMessage.current = message
  }, [message])
  const openSheet = useCallback(
    (via: 'longPress' | 'press') =>
      openActions(pressedMessage.current, via, rewindable ? { rewindable } : undefined),
    [openActions, rewindable]
  )
  const tabOffered = useSyncExternalStore(
    replyActions?.subscribe ?? NO_SUBSCRIBE,
    replyActions?.tabOffered ?? NOT_OFFERED
  )
  const botAnswers = useMobileNativeChatBotAnswers()
  const quietTurn = useContext(MobileNativeChatQuietTurnContext)
  // As MobileNativeChatAnswerProse draws it: a bot's quiet marker leaves nothing to select.
  const drawnProse = quietBotAnswerBlocks(prose, {
    botAnswer: message.role === 'assistant' && botAnswers,
    streaming: growing,
    ...quietTurn
  }).blocks
  const selectsText = replyLongPressSelectsText({
    platform: Platform.OS,
    tabOffered,
    role: message.role,
    fromAgent,
    drawnProse
  })
  const longPress = useCallback(() => openSheet('longPress'), [openSheet])
  useEffect(
    () => (selectsText ? replyActions?.register(message.id, () => openSheet('press')) : undefined),
    [selectsText, replyActions, message.id, openSheet]
  )
  return selectsText ? undefined : longPress
}
