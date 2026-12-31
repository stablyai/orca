import type { NativeChatMessage, NativeChatTextBlock } from '#shared/native-chat/native-chat-types'
import {
  noteRevisedInPlace,
  revisedInPlace
} from '#shared/agent-session/view/revised-in-place-lists'
import { AGENT_SESSION_RESTART_CONTINUATION_NOTE } from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { AGENT_SESSION_TURN_NOTICE_PRESENTATION } from '#shared/agent-session/journal/agent-session-turn-notice'

type Rows = {
  messages: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
}

/** A drawn-only mark on a stop whose "asked to continue" note was folded into it; never stored. */
export function isContinuedStop(block: NativeChatTextBlock): boolean {
  return 'restartContinued' in block
}

function soleSystemBlock(message: NativeChatMessage | undefined) {
  const block =
    message?.role === 'system' && message.blocks.length === 1 ? message.blocks[0] : undefined
  return block?.type === 'text' ? block : undefined
}

/** A stop for a move draws no row of its own, so its note stays one. */
function isStop(message: NativeChatMessage | undefined): boolean {
  const stop = soleSystemBlock(message)?.orcaStop
  return stop !== undefined && stop.cause !== 'move'
}

function isContinuedNote(message: NativeChatMessage | undefined): boolean {
  const block = soleSystemBlock(message)
  return (
    block?.text === AGENT_SESSION_RESTART_CONTINUATION_NOTE &&
    !block.failure &&
    !block.orcaStop &&
    !block.providerFrame &&
    (block.tone === undefined || block.tone === 'notice') &&
    (block.presentation === undefined ||
      block.presentation === AGENT_SESSION_TURN_NOTICE_PRESENTATION)
  )
}

// One joined row per stop, so its drawn row keeps its identity across transcript updates.
const joinedStops = new WeakMap<NativeChatMessage, NativeChatMessage>()

function joinedStop(message: NativeChatMessage): NativeChatMessage {
  const known = joinedStops.get(message)
  if (known) {
    return known
  }
  const joined: NativeChatMessage = {
    ...message,
    blocks: message.blocks.map((block) =>
      block.type === 'text' && block.orcaStop ? { ...block, restartContinued: true } : block
    )
  }
  joinedStops.set(message, joined)
  return joined
}

// Per list: the turn keys it was joined with, the result, and the dropped notes' indexes in order.
const joinedRows = new WeakMap<
  readonly NativeChatMessage[],
  { turnKeys: Rows['turnKeys']; joined: Rows; dropped: readonly number[] }
>()

/** A streaming reply revises rows in place; replacing just those avoids a pass over history. */
function revisedJoin(rows: Rows): Rows | null {
  const revision = revisedInPlace(rows.messages)
  const prior = revision && joinedRows.get(revision.from)
  if (
    !revision ||
    !prior ||
    prior.turnKeys !== rows.turnKeys ||
    revision.at.some((index) =>
      [revision.from[index], rows.messages[index]].some(
        (row) => isStop(row) || isContinuedNote(row)
      )
    )
  ) {
    return null
  }
  if (prior.dropped.length === 0) {
    joinedRows.set(rows.messages, { ...prior, joined: rows })
    return rows
  }
  const messages = prior.joined.messages.slice()
  const positions = revision.at.map((index) => {
    const position = index - prior.dropped.filter((dropped) => dropped < index).length
    messages[position] = rows.messages[index]!
    return position
  })
  noteRevisedInPlace(messages, prior.joined.messages, positions)
  const joined = { messages, turnKeys: prior.joined.turnKeys }
  joinedRows.set(rows.messages, { ...prior, joined })
  return joined
}

/** Orca's stop and its "asked the agent to continue" note are one event, so they draw as one row. */
export function withJoinedRestartRows(rows: Rows): Rows {
  const revised = revisedJoin(rows)
  if (revised) {
    return revised
  }
  const dropped: number[] = []
  rows.messages.forEach((message, index) => {
    if (!isContinuedNote(message) || !isStop(rows.messages[index - 1])) {
      return
    }
    const stopTurn = rows.turnKeys[index - 1]
    const noteTurn = rows.turnKeys[index]
    if (!stopTurn || !noteTurn || stopTurn === noteTurn) {
      dropped.push(index)
    }
  })
  const notes = new Set(dropped)
  const joined =
    dropped.length === 0
      ? rows
      : {
          messages: rows.messages.flatMap((message, index) =>
            notes.has(index) ? [] : [notes.has(index + 1) ? joinedStop(message) : message]
          ),
          turnKeys: rows.turnKeys.filter((_, index) => !notes.has(index))
        }
  joinedRows.set(rows.messages, { turnKeys: rows.turnKeys, joined, dropped })
  return joined
}
