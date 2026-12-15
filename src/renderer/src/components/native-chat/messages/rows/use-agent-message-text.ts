import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { AgentMessageSource } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { agentMessageTranscriptText } from '../../../../../../shared/agent-session/view/messages/agent-message-display-text'
import {
  foldedMailCard,
  type FoldedMailCardModel
} from '../../../../../../shared/agent-session/view/messages/folded-mail-card'

export function useFoldedMail(
  message: NativeChatMessage,
  from: AgentMessageSource,
  unfoldedForFind: boolean | undefined
): FoldedMailCardModel | null {
  const showJson = useAppStore((state) => state.settings?.nativeChatShowMailJson === true)
  return useMemo(
    () =>
      unfoldedForFind ? null : foldedMailCard(message.blocks, from, message.shortened, showJson),
    [message.blocks, from, message.shortened, showJson, unfoldedForFind]
  )
}

export function useAgentMessageText(message: NativeChatMessage, from?: AgentMessageSource): string {
  const showJson = useAppStore((state) => state.settings?.nativeChatShowMailJson === true)
  return useMemo(
    () => agentMessageTranscriptText(message.blocks, from, message.shortened, showJson),
    [message.blocks, from, message.shortened, showJson]
  )
}
