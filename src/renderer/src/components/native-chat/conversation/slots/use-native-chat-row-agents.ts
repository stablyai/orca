import { useMemo } from 'react'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { projectionBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { nativeChatRowAgents } from '../../../../../../shared/native-chat/transcript/notices/native-chat-row-agents'

/** The agent each row before the chat's latest switch ran under. Switch dividers never stream, so a
 *  streaming reply keeps this across its text-only revisions. */
export function useNativeChatRowAgents(messages: readonly NativeChatMessage[]) {
  const structure = projectionBesideStreamedText(messages)
  return useMemo(() => nativeChatRowAgents(structure), [structure])
}
