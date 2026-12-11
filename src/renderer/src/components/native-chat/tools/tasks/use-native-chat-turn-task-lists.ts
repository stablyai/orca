import { useMemo } from 'react'
import { projectionBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTaskList } from '../../../../../../shared/native-chat/input/task-lists/native-chat-task-list'
import { nativeChatTurnTaskLists } from '../../../../../../shared/native-chat/input/task-lists/native-chat-task-list-state'

export function useNativeChatTurnTaskLists(
  messages: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[]
): ReadonlyMap<string, NativeChatTaskList> {
  // Task lists come from tool calls, never reply text, so earlier turns hold while a reply streams.
  const structure = projectionBesideStreamedText(messages)
  return useMemo(() => nativeChatTurnTaskLists(structure, turnKeys), [structure, turnKeys])
}
