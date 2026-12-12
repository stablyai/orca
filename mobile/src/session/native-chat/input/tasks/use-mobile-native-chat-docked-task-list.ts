import { useMemo } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatDockedTaskList } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list-state'
import type { NativeChatTaskList } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list'
import {
  nativeChatTurnMembership,
  type NativeChatTurnJournal
} from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'

/** The plan above the composer; the journal's turns tell a steer the agent took in from a new turn. */
export function useMobileNativeChatDockedTaskList(
  messages: readonly NativeChatMessage[],
  turnJournal: NativeChatTurnJournal | null
): NativeChatTaskList | null {
  return useMemo(
    () =>
      nativeChatDockedTaskList(
        messages,
        turnJournal ? nativeChatTurnMembership(messages, turnJournal).turnKeys : undefined
      ),
    [messages, turnJournal]
  )
}
