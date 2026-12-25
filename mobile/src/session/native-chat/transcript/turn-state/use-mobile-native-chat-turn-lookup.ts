import { useMemo } from 'react'
import { positionsRevisedFrom } from '../../../../../../src/shared/agent-session/view/revised-in-place-lists'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { rowsBesideStreamedText } from '../../../../../../src/shared/agent-session/view/structured-agent-session-streamed-text-rows'
import {
  nativeChatTurnMembership,
  type NativeChatTurnJournal,
  type NativeChatTurnMembership
} from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'

type TurnLookup = (rows: readonly NativeChatMessage[]) => NativeChatTurnMembership

function sameTurnRow(prev: NativeChatMessage, next: NativeChatMessage): boolean {
  return (
    prev === next ||
    ((next.role === 'assistant' || next.role === 'reasoning') &&
      next.role === prev.role &&
      next.id === prev.id &&
      next.unsent === prev.unsent &&
      next.journalPosition?.sequence === prev.journalPosition?.sequence &&
      next.journalPosition?.index === prev.journalPosition?.index)
  )
}

function sameTurnRows(
  before: readonly NativeChatMessage[],
  after: readonly NativeChatMessage[]
): boolean {
  if (before === after) {
    return true
  }
  if (before.length !== after.length) {
    return false
  }
  const revised = positionsRevisedFrom(after, before)
  if (revised) {
    return revised.every((index) => sameTurnRow(before[index]!, after[index]!))
  }
  for (let index = 0; index < before.length; index++) {
    if (!sameTurnRow(before[index]!, after[index]!)) {
      return false
    }
  }
  return true
}

// A folded reply can change text without changing the turn it belongs to.
function createTurnLookup(journal: NativeChatTurnJournal | null): TurnLookup {
  let previous: { rows: readonly NativeChatMessage[]; turns: NativeChatTurnMembership } | undefined
  return (rows) => {
    if (previous && sameTurnRows(previous.rows, rows)) {
      previous.rows = rows
      return previous.turns
    }
    const turns = nativeChatTurnMembership(rows, journal)
    previous = { rows, turns }
    return turns
  }
}

export function useMobileNativeChatTurnLookup(journal: NativeChatTurnJournal | null): TurnLookup {
  const items = journal && rowsBesideStreamedText(journal.items)
  const { submissions, latestTurn, working } = journal ?? {}
  return useMemo(
    () =>
      createTurnLookup(items && submissions ? { items, submissions, latestTurn, working } : null),
    [items, submissions, latestTurn, working]
  )
}
