import { useMemo } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  nativeChatDockedTaskList,
  nativeChatDockedTaskListNeedsTurns
} from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list-state'
import type { NativeChatTaskList } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list'
import {
  nativeChatTurnMembership,
  type NativeChatTurnJournal
} from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import { nativeChatRowsInDrawOrder } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-grouping'

/** The plan above the composer; the journal's turns tell a steer the agent took in from a new turn. */
export function useMobileNativeChatDockedTaskList(
  messages: readonly NativeChatMessage[],
  turnJournal: NativeChatTurnJournal | null
): NativeChatTaskList | null {
  return useMemo(() => {
    if (!turnJournal || !nativeChatDockedTaskListNeedsTurns(messages)) {
      return nativeChatDockedTaskList(messages)
    }
    const { turnKeys, drawOrder } = nativeChatTurnMembership(messages, turnJournal)
    return nativeChatDockedTaskList(
      nativeChatRowsInDrawOrder(messages, drawOrder),
      nativeChatRowsInDrawOrder(turnKeys, drawOrder)
    )
  }, [messages, turnJournal])
}
