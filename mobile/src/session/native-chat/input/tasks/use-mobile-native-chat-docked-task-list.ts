import { useMemo } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  nativeChatDockedTaskList,
  nativeChatDockedTaskListBeforeTurns
} from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list-state'
import type { NativeChatTaskList } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list'
import type { NativeChatTurnJournal } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import { nativeChatRowsInDrawOrder } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-grouping'
import { useMobileNativeChatTurnLookup } from '../../transcript/turn-state/use-mobile-native-chat-turn-lookup'

/** The plan above the composer; the journal's turns tell a steer the agent took in from a new turn. */
export function useMobileNativeChatDockedTaskList(
  messages: readonly NativeChatMessage[],
  turnJournal: NativeChatTurnJournal | null
): NativeChatTaskList | null {
  const lookup = useMobileNativeChatTurnLookup(turnJournal)
  return useMemo(() => {
    if (!turnJournal) {
      return nativeChatDockedTaskList(messages)
    }
    const current = nativeChatDockedTaskListBeforeTurns(messages)
    if (current !== 'needs-turns') {
      return current
    }
    const { turnKeys, drawOrder } = lookup(messages)
    return nativeChatDockedTaskList(
      nativeChatRowsInDrawOrder(messages, drawOrder),
      nativeChatRowsInDrawOrder(turnKeys, drawOrder)
    )
  }, [messages, turnJournal, lookup])
}
