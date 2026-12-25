import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import { endedChatTurnRow } from '../external-conversations/external-conversation-turn-opener'
import { withContinuation, type BotContinuedTurn } from './bot-turn-continuation'
import {
  readBotActingTurnWithin,
  type BotActingTurn,
  type BotActingTurnLookups
} from './access/bot-request-asker'
import { isRootTurnRecord } from './bot-turn-messages'

/** The acting turn from the newest turns back, widening the read until one decides it or the read
 *  holds the whole chat: a turn woken only by a worker's report reads the one before it. `before`:
 *  only turns that ended before this one (its turn id or row item id) count, so a turn that opened
 *  since is never read; none when the chat holds no such turn. */
export function readNewestBotActingTurn(
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  lookups: BotActingTurnLookups,
  before?: string,
  /** False reads only the newest turn, by index alone (an unreadable one throws), settling as if
   *  it were the whole chat: enough for what that turn alone can say, such as where its work started. */
  widen = true
): Promise<BotActingTurn> {
  return readNewestTurn(reads, lookups, before, widen, (turn) => turn)
}

/** `readNewestBotActingTurn` with what the turn continues, read wider when Orca's own continue
 *  resumes a turn past the read: only for a chain's key, as a send or an item add records it. */
export function readNewestContinuedTurn(
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  lookups: BotActingTurnLookups
): Promise<BotContinuedTurn> {
  return readNewestTurn(reads, lookups, undefined, true, (turn, items, submissions, held) =>
    withContinuation(turn, items, submissions, lookups, held)
  )
}

async function readNewestTurn<T extends BotActingTurn>(
  reads: Pick<JournalSqlReads, 'operationWindow'>,
  lookups: BotActingTurnLookups,
  before: string | undefined,
  widen: boolean,
  /** Null when the turn needs rows past the newest `held` turns, so the read widens. */
  settle: (
    turn: BotActingTurn,
    items: readonly AgentJournalRenderItem[],
    submissions: readonly AgentJournalSubmission[],
    held: number | null
  ) => T | null
): Promise<T> {
  if (!widen && before !== undefined) {
    // Finding a turn before another may need older turns, which an unwidened read never reads.
    throw new Error('an unwidened acting-turn read takes no earlier turn')
  }
  for (let newestTurns = widen ? 8 : 1; ; newestTurns *= 4) {
    const { snapshot, complete } = await reads.operationWindow({
      latestTurns: newestTurns,
      // Who a turn acted for is in its messages and turn rows; its tool calls would only fill memory.
      turnShape: true,
      // Its own sends say all one turn can; an older unanswered one would only pin the read back.
      ...(widen ? {} : { anchorsOnly: true, indexedOnly: true })
    })
    let items = snapshot.items
    if (before !== undefined) {
      // A chat runs one turn at a time: every row of an earlier turn precedes this turn's row.
      const row = endedChatTurnRow(items, before)
      if (!row && !complete) {
        continue
      }
      items = row ? items.filter((item) => item.sequence < row.sequence) : []
    }
    const held = complete || !widen ? null : newestTurns
    const turn = readBotActingTurnWithin(items, lookups, snapshot.submissions, held)
    const read = turn && settle(turn, items, snapshot.submissions, held)
    if (read) {
      const newest = items.findLast(isRootTurnRecord)
      return newest ? { ...read, turnItemId: newest.itemId } : read
    }
  }
}
