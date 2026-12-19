import { useMemo } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  nativeChatDockedTaskList,
  nativeChatDockedTaskListNeedsTurns
} from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list-state'
import type { NativeChatTaskList } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list'
import type { NativeChatTaskSeedList } from '../../../../../../src/shared/native-chat/input/native-chat-claude-task-updates'
import {
  nativeChatTurnMembership,
  type NativeChatTurnJournal
} from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import { nativeChatRowsInDrawOrder } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-grouping'

type Turns = Pick<ReturnType<typeof nativeChatTurnMembership>, 'turnKeys' | 'drawOrder'>

// Streaming revises rows in place, so turns hold until the row count, a user row's place or the
// journal's records change.
let cached: { structure: readonly unknown[]; turns: Turns } | null = null

function structureOf(
  messages: readonly NativeChatMessage[],
  journal: NativeChatTurnJournal
): unknown[] {
  const structure: unknown[] = [
    messages.length,
    journal.items.length,
    journal.submissions,
    journal.latestTurn
  ]
  messages.forEach((message, index) => {
    if (message.role === 'user') {
      structure.push(index, message.id, message.unsent, message.journalPosition?.sequence)
    }
  })
  return structure
}

function turnsOf(messages: readonly NativeChatMessage[], journal: NativeChatTurnJournal): Turns {
  const structure = structureOf(messages, journal)
  if (
    cached?.structure.length !== structure.length ||
    cached.structure.some((part, index) => part !== structure[index])
  ) {
    const { turnKeys, drawOrder } = nativeChatTurnMembership(messages, journal)
    cached = { structure, turns: { turnKeys, drawOrder } }
  }
  return cached.turns
}

/** The plan above the composer; the journal's turns tell a steer the agent took in from a new turn. */
export function useMobileNativeChatDockedTaskList(
  messages: readonly NativeChatMessage[],
  turnJournal: NativeChatTurnJournal | null,
  seed?: NativeChatTaskSeedList | null
): NativeChatTaskList | null {
  return useMemo(() => {
    if (!turnJournal || !nativeChatDockedTaskListNeedsTurns(messages)) {
      return nativeChatDockedTaskList(messages, undefined, seed)
    }
    const { turnKeys, drawOrder } = turnsOf(messages, turnJournal)
    return nativeChatDockedTaskList(
      nativeChatRowsInDrawOrder(messages, drawOrder),
      nativeChatRowsInDrawOrder(turnKeys, drawOrder),
      seed
    )
  }, [messages, turnJournal, seed])
}
