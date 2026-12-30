import { parseAgentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { botGroupWokenOperation, type BotGroupMessage } from '#shared/bots/groups/bot-group'
import {
  botGroupLatestOperation,
  botGroupOrcaContinue,
  botGroupTurnContinued,
  botGroupTurnOperation,
  isCommandTurn,
  turnSubmission
} from '#shared/bots/groups/bot-group-turn-operations'
import type { BotGroupTakesOver, GroupJournal } from '#shared/bots/groups/bot-group-turn-takeovers'
import { structuredAgentTurnAnchors } from '#shared/native-chat/transcript/turns/native-chat-turn-membership'
import type { JournalSqlReads } from '../../native-chat/agent-session-journal/journal-sql-reads'
import { botGroupRoomTakesOver } from './bot-group-follow-up-delivery'
import type { BotGroupRuntime } from './bot-group-runtime'
import { retryBotGroupWrite } from './bot-group-write-retry'

export type GroupTurnOperation = {
  operationId: string
  /** The turn's own operation, when no send opened it: `operationId` is then an earlier turn's. */
  wokenOperationId?: string
  /** No record names that operation: it is only the newest. */
  guessed?: true
}

/** The group operation one of a member's turns runs, owned by that member, or null. */
export async function turnGroupOperation(
  groups: BotGroupRuntime,
  sessionId: string,
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  turnItemId: string
): Promise<GroupTurnOperation | null> {
  const owner = groups.store.memberOf(sessionId)
  if (!owner) {
    return null
  }
  // Attribution walks back from the turn, so the window ends where the turn after it opens: its cost
  // never grows with what the chat ran since. It holds the turn before, the room turn a wake follows.
  const { snapshot } = await reads.operationWindow({
    caller: 'bot-group-turn-operation',
    itemIds: [turnItemId],
    throughAnchoredTurns: true,
    turnShape: true
  })
  const takesOver = botGroupRoomTakesOver(groups, {
    groupId: owner.group.id,
    threadId: owner.threadId
  })
  const work = await continuedOperation(reads, snapshot, turnItemId, takesOver)
  const recorded = work?.recorded ? work.operationId : undefined
  const operationId =
    recorded ??
    botGroupLatestOperation(snapshot, turnItemId, takesOver) ??
    (await wokenTurnOperation(reads, turnItemId, takesOver))
  const owned = operationId
    ? groups.store
        .operationMessage(operationId)
        ?.turns.some((turn) => turn.operationId === operationId && turn.sessionId === sessionId)
    : false
  if (!operationId || !owned) {
    return null
  }
  const guessed = recorded ? {} : { guessed: true as const }
  return botGroupTurnOperation(snapshot, turnItemId) === null
    ? { operationId, wokenOperationId: botGroupWokenOperation(sessionId, turnItemId), ...guessed }
    : { operationId, ...guessed }
}

/** Kept with the mail links, which go when the group does. */
export const guessedOperation = (operationId: string): string => `guessed:${operationId}`

/** `turnGroupOperation` for a turn that sends mail or starts a worker: what comes back to a guessed
 *  operation must quote no question. */
export async function sendingGroupOperation(
  ...args: Parameters<typeof turnGroupOperation>
): Promise<GroupTurnOperation | null> {
  const sent = await turnGroupOperation(...args)
  if (sent?.guessed) {
    const { operationId } = sent
    const mark = () => args[0].store.bindPeerMail(guessedOperation(operationId), operationId)
    await retryBotGroupWrite(args[0], mark)
  }
  return sent
}

/** For a turn no send opened (a background task's end woke the member), the operation of the
 *  newest earlier turn any send opened, room or not (the caller's ownership check rejects the
 *  rest), widening the read over the newest turns until one did. */
export async function wokenTurnOperation(
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  turnItemId: string,
  takesOver?: BotGroupTakesOver
): Promise<string | null> {
  for (let newestTurns = 8; ; newestTurns *= 4) {
    const { snapshot, complete } = await reads.operationWindow({
      caller: 'bot-group-turn-operation',
      latestTurns: newestTurns,
      includeUnansweredHistory: true,
      turnShape: true
    })
    const operationId = botGroupLatestOperation(snapshot, turnItemId, takesOver)
    // A window of the newest turns that lacks the turn never proves it: the live turn is always in
    // it, and a sending turn a later one followed goes unproven rather than read from the whole chat.
    if (operationId || complete || !snapshot.items.some((item) => item.itemId === turnItemId)) {
      return operationId
    }
  }
}

/** Such a record names itself; Codex's always names a prompt, which then exists nowhere. A prompt
 *  typed outside Orca has no send either, but its turn is private to that chat. */
export function openedByMember(
  snapshot: GroupJournal,
  itemId: string,
  anchors: ReadonlyMap<string, string> = structuredAgentTurnAnchors(
    snapshot.items,
    snapshot.submissions
  )
): boolean {
  const opener = turnBody(snapshot, itemId)?.userItemId
  return (
    opener === itemId ||
    (opener !== undefined &&
      parseAgentJournalItemKey(opener)?.provider === 'codex' &&
      anchors.get(itemId) === itemId)
  )
}

function turnBody(snapshot: GroupJournal, itemId: string) {
  const body = snapshot.items.find((item) => item.itemId === itemId)?.body
  return body?.kind === 'turn' ? body : undefined
}

/** `recorded`: the agent's own records name it, rather than the order of its turns. */
type ContinuedWork = { operationId: string; recorded: boolean }

/** One window's part of `continuedOperation`: its answer, or the turn it must be read around next. */
function continuedWithin(
  snapshot: GroupJournal,
  turnItemId: string,
  postedAs: (turnItemId: string) => BotGroupMessage | null,
  takesOver: BotGroupTakesOver
): ContinuedWork | { before: string; recorded: boolean } | null {
  const anchors = structuredAgentTurnAnchors(snapshot.items, snapshot.submissions)
  const turns = [...anchors.keys()]
  let itemId = turnItemId
  let recorded = true
  for (let at = turns.indexOf(itemId); at >= 0; at = turns.indexOf(itemId)) {
    const send = turnSubmission(snapshot, itemId, anchors)
    if (send && !botGroupOrcaContinue(send) && !isCommandTurn(send, itemId)) {
      const operationId = botGroupTurnOperation(snapshot, itemId, anchors, takesOver)
      // Which of two posts one turn answered started the work is not known.
      recorded &&= botGroupTurnContinued(snapshot, itemId, takesOver).length === 0
      return operationId ? { operationId, recorded } : null
    }
    if (!send && !openedByMember(snapshot, itemId, anchors)) {
      return null
    }
    const posted = send ? null : postedAs(itemId)
    if (posted) {
      return { operationId: posted.id, recorded: recorded && posted.serves?.text !== undefined }
    }
    const origin = turnBody(snapshot, itemId)?.originTurnItemId
    recorded &&= origin !== undefined || send !== undefined
    const before = origin ?? turns[at - 1]
    if (before === undefined) {
      break
    }
    // Only earlier turns are left to find, so a damaged origin can't loop.
    turns.length = at
    itemId = before
  }
  return { before: itemId, recorded }
}

/** The operation whose work this turn goes on with: of the turn its record names as its origin, else
 *  of the turn before, back past turns that went on with earlier work too. Null once that reaches a
 *  prompt typed outside Orca, whose work is private to that chat. */
export async function continuedOperation(
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  journal: GroupJournal,
  turnItemId: string,
  takesOver: BotGroupTakesOver,
  postedAs: (turnItemId: string) => BotGroupMessage | null = () => null
): Promise<ContinuedWork | null> {
  let snapshot = journal
  let recorded = true
  for (let itemId = turnItemId; ;) {
    const found = continuedWithin(snapshot, itemId, postedAs, takesOver)
    recorded &&= found?.recorded === true
    if (!found || 'operationId' in found) {
      return found && { ...found, recorded }
    }
    if (found.before === itemId) {
      return null
    }
    itemId = found.before
    // Holds the turn and the one before it, however long the chat is.
    const window = { itemIds: [itemId], throughAnchoredTurns: true, turnShape: true }
    snapshot = (await reads.operationWindow({ ...window, caller: 'bot-group-turn-operation' }))
      .snapshot
  }
}
