// The room request a member's turn serves, keyed by the post that started it, so every member's
// items and requests for one post share a key, and the owner's words when the owner typed it.
import { startsBotGroupRequest, type BotGroupMessage } from '../../shared/bots/bot-group-schema'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { JournalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import type { BotContinuedTurn } from './bot-turn-continuation'
import { requestScope, rootOf } from './bot-group-mail-root'
import type { BotGroupStore } from './bot-group-store'
import { servedGroupOperation, turnGroupOperation } from './bot-group-turn-operation'
import { MAX_REQUEST_TEXT } from './requests/bot-request-text'
import type { BotItemOrigin } from '../../shared/bots/bot-item-origin'

/** The owner's own words: a post stamped as typed by the owner, never an automation's run or event
 *  (also served as the owner's), whatever else it carries. */
const ownersOwnPost = (line: BotGroupMessage): boolean =>
  line.author.kind === 'owner' &&
  line.typedAtHostByOwner === true &&
  !line.automationRun &&
  !line.memorySource &&
  !line.triggeredBy

/** The room line a member's turn runs on, from the operation that delivered it, and its request. */
export function groupTurnLine(store: BotGroupStore, sessionId: string, operationId: string | null) {
  const message = operationId ? store.operationMessage(operationId) : null
  const turn = message?.turns.find(
    (entry) => entry.operationId === operationId && entry.sessionId === sessionId
  )
  return message && turn ? { turn, root: rootOf(message) } : null
}

/** A room member's chat: its rooms' lines and its own journal. */
export type GroupTurnChat = {
  store: BotGroupStore
  reads: () => Promise<Pick<JournalSqlReads, 'operationWindow'>>
  /** The operation one of its turns runs, when the caller has read it. */
  running?: { turnItemId: string; operationId: string | null }
}

/**
 * The room request a member's turn serves, keyed by the line that started it (the owner's post, or
 * a member's line for an item change or a late report), whichever member runs it and however it got
 * there: its own turn on the post, an @mention hand-off, a peer's request. A turn a peer request woke
 * reads it from that request's record, which every host writes; any other from the room line its
 * opening send delivered, or a person's later post that took the turn over, as its peer requests do.
 * Null when neither names a line this room holds.
 */
export async function groupTurnRequest(
  { store, reads, running: known }: GroupTurnChat,
  db: OrchestrationDb,
  sessionId: string,
  turn: Pick<BotContinuedTurn, 'requestIds' | 'openerOperationId' | 'openedBy' | 'turnItemId'>
): Promise<{ rootKey: string; start: Omit<BotItemOrigin, 'rootKey'> } | null> {
  const found = store.memberOf(sessionId)
  if (!found) {
    return null
  }
  const served = async () => {
    const opened = turn.openerOperationId ?? null
    const running =
      known && known.turnItemId === turn.turnItemId
        ? known.operationId
        : turn.turnItemId
          ? await turnGroupOperation({ store }, sessionId, await reads(), turn.turnItemId)
          : null
    const room = { groupId: found.group.id, threadId: found.threadId }
    return servedGroupOperation({ store }, room, opened, running)
  }
  const rootRequestId =
    // Only a turn a peer request opened; one steered into a turn a post opened keeps the post's line.
    turn.requestIds.length > 0 && turn.openedBy === undefined
      ? turn.requestIds.flatMap((id) => {
          const row = db.getBotRequest(id)
          const scope = row ? requestScope(row) : null
          return scope?.id === found.group.id ? [scope.rootRequestId] : []
        })[0]
      : groupTurnLine(store, sessionId, await served())?.root.rootRequestId
  const line = rootRequestId ? store.message(rootRequestId) : null
  if (!line || line.groupId !== found.group.id || !startsBotGroupRequest(line)) {
    return null
  }
  const words = ownersOwnPost(line) ? sliceAtCodeUnitLimit(line.text.trim(), MAX_REQUEST_TEXT) : ''
  return {
    rootKey: `group:${line.groupId}:${line.id}`,
    start: { kind: 'group', at: line.createdAt, request: words || null }
  }
}
