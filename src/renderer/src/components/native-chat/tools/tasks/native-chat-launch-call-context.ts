import { createContext, useContext, useMemo } from 'react'
import {
  isToolCallBlock,
  type NativeChatMessage,
  type NativeChatToolCallBlock
} from '../../../../../../shared/native-chat/native-chat-types'

const NO_MESSAGES: readonly NativeChatMessage[] = []

/** The transcript's loaded rows, folded ones included; its identity holds while a reply streams. */
export const NativeChatLoadedMessagesContext =
  createContext<readonly NativeChatMessage[]>(NO_MESSAGES)

/** The call that started a background task; undefined when older history holds it. */
export function useNativeChatLaunchCall(
  callId: string | undefined
): NativeChatToolCallBlock | undefined {
  const messages = useContext(NativeChatLoadedMessagesContext)
  return useMemo(() => {
    if (callId === undefined) {
      return undefined
    }
    for (let index = messages.length - 1; index >= 0; index--) {
      const call = messages[index]!.blocks.find(
        (block): block is NativeChatToolCallBlock =>
          isToolCallBlock(block) && block.callId === callId
      )
      if (call) {
        return call
      }
    }
    return undefined
  }, [callId, messages])
}
