import { useCallback, useContext, useLayoutEffect, useRef } from 'react'
import { Platform } from 'react-native'
import { quietBotAnswerBlocks } from '#shared/bot-quiet-result'
import {
  isTextBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '#shared/native-chat/native-chat-types'
import { withoutNativeChatVisualDirectiveLines } from '#shared/native-chat/visuals/native-chat-visual-directive'
import { useMobileNativeChatBotAnswers } from '../../mobile-native-chat-bot-identity'
import { MobileNativeChatQuietTurnContext } from '../message-content/MobileNativeChatAnswerProse'
import { MobileNativeChatReplySheetsContext } from './MobileNativeChatReplySheets'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'

// Inline and reference images, and the lines that define references. Bounded, so no long line is slow.
const IMAGE =
  /!\[[^\]\n]{0,300}\](?:\((?:[^()\n]|\([^()\n]{0,300}\)){0,2000}\)|\[[^\]\n]{0,300}\])?|^ {0,3}\[[^\]\n]{1,300}\]:.*$/gm
const BEYOND_RULES = /[^\s*_-]/

/** False for a reply of only visuals, images or rules: with nothing to select, it keeps its sheet. */
function drawsWords(block: NativeChatBlock): boolean {
  return (
    isTextBlock(block) &&
    BEYOND_RULES.test(withoutNativeChatVisualDirectiveLines(block.text).replace(IMAGE, ''))
  )
}

/** What a long press does: it opens the message's actions, but on an agent's reply it selects the words,
 *  and the selection bar offers the actions. */
export function useMobileNativeChatMessagePress({
  message,
  rewindable,
  reply,
  growing
}: {
  message: NativeChatMessage
  rewindable: true | undefined
  /** An agent's own reply as it is drawn; null for any other message. */
  reply: NativeChatBlock[] | null
  growing: boolean
}): { onLongPress: () => void; selectsText: boolean } {
  const { openActions } = useContext(MobileNativeChatRowOverlaysContext)
  const sheets = useContext(MobileNativeChatReplySheetsContext)
  const botAnswer = useMobileNativeChatBotAnswers()
  const quietTurn = useContext(MobileNativeChatQuietTurnContext)
  // A ref keeps the memoized Markdown context stable as the message streams.
  const pressed = useRef(message)
  useLayoutEffect(() => {
    pressed.current = message
  }, [message])
  const onLongPress = useCallback(
    () => openActions(pressed.current, 'longPress', rewindable ? { rewindable } : undefined),
    [openActions, rewindable]
  )
  const selectsText =
    Platform.OS === 'web' &&
    sheets !== null &&
    reply !== null &&
    quietBotAnswerBlocks(reply, { botAnswer, streaming: growing, ...quietTurn }).blocks.some(
      drawsWords
    )
  useLayoutEffect(
    () =>
      selectsText
        ? sheets?.register(message.id, () => openActions(pressed.current, 'press'))
        : undefined,
    [selectsText, sheets, message.id, openActions]
  )
  return { onLongPress, selectsText }
}
