// A member's turn that no message opened, as a background task's end wakes it, posts its reply to
// the room as a line of its own under the request its last room turn served.
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { parseAgentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { compareAgentJournalItems } from '../../shared/agent-session/journal/agent-session-journal-position'
import { isQuietBotResult } from '../../shared/bot-quiet-result'
import {
  botGroupCompletedReply,
  BOT_GROUP_WOKEN_OPERATION_PREFIX,
  type BotGroupMessage
} from '../../shared/bots/bot-group'
import { ownerPostAfterWokenTurn } from '../../shared/bots/bot-group-room-order'
import {
  botGroupCarriedOnWokenTurn,
  botGroupTurnNamesSend,
  botGroupTurnOperation
} from '../../shared/bots/bot-group-turn-operations'
import {
  carriedOnStretch,
  rowsOfTurn,
  takeoverStretch,
  turnTakeovers,
  type BotGroupTakesOver,
  type GroupJournal
} from '../../shared/bots/bot-group-turn-takeovers'
import type { JournalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import type { BotGroupReplyIntent } from '../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import { requireStructuredHost } from './bot-chat-session'
import { frozenBotGroupTurnItems } from './bot-group-frozen-turn-items'
import { handOffGroupMentions } from './bot-group-mention-handoffs'
import type { BotGroupRuntime } from './bot-group-runtime'
import type { BotGroupStore } from './bot-group-store'
import { turnGroupOperation } from './bot-group-turn-operation'

export type WokenTurnEnd = {
  itemId: string
  turnId: string
  completed: boolean
  outcome?: BotGroupMessage['turns'][number]['outcome']
  durationMs?: number
}

/** The room line a woken turn's reply posts as: one per member session and native turn, so an end
 *  read again (a replayed intent, a restart) finds it already posted. */
export function wokenGroupReplyLineId(sessionId: string, turnId: string): string {
  return `${BOT_GROUP_WOKEN_OPERATION_PREFIX}${sessionId}:${turnId}`
}

/** `read`, read once more at once if it failed while the work it serves is still current. */
export function readAgainIfCurrent<T>(
  read: () => Promise<T>,
  isCurrent: () => boolean
): Promise<T> {
  return read().catch((error: unknown) => {
    if (!isCurrent()) {
      throw error
    }
    return read()
  })
}

/** The turn the member opened on its own whose reply this turn's end is: itself, or the one Orca's
 *  continue carries on in it. A record naming another of Orca's sends had an opener this read lacks;
 *  one naming none is an older host's. */
export function wokenTurnAnswered(
  snapshot: GroupJournal,
  turnItemId: string,
  takesOver: BotGroupTakesOver
): string | null {
  return botGroupTurnNamesSend(turnRecord(snapshot, turnItemId)) ||
    botGroupTurnOperation(snapshot, turnItemId)
    ? botGroupCarriedOnWokenTurn(snapshot, turnItemId, takesOver)
    : turnItemId
}

const turnRecord = (snapshot: GroupJournal, turnItemId: string) =>
  snapshot.items.find(({ itemId }) => itemId === turnItemId)

/** Whether the turn's record names one of Orca's sends by the provider's own id, as a Claude turn
 *  does: the journal keeps it as an alias of the send's row. An id with no alias is no send's. */
async function namesSendByAlias(
  reads: Pick<JournalSqlReads, 'canonicalItemIds'>,
  record: AgentJournalRenderItem | undefined
): Promise<boolean> {
  const opener = record?.body.kind === 'turn' ? record.body.userItemId : undefined
  if (opener === undefined || opener === record?.itemId) {
    return false
  }
  const named = await reads.canonicalItemIds([opener])
  return named.some(
    ({ canonicalItemId }) => parseAgentJournalItemKey(canonicalItemId)?.provider === 'orca'
  )
}

/** The woken turn's rows as they stood when `endedItemId` ended: its own before any person's post
 *  steered in, then those of each turn Orca carried it on in up to that one. */
function wokenStretch(
  snapshot: GroupJournal,
  wokenItemId: string,
  endedItemId: string,
  takesOver: BotGroupTakesOver
) {
  const rows = rowsOfTurn(snapshot, wokenItemId)
  const takeovers = turnTakeovers(snapshot, wokenItemId, rows, undefined, takesOver)
  let stretch = takeoverStretch(rows, wokenItemId, takeovers, null)
  if (endedItemId === wokenItemId) {
    return stretch
  }
  for (const { itemId, body } of snapshot.items) {
    if (
      body.kind === 'turn' &&
      botGroupCarriedOnWokenTurn(snapshot, itemId, takesOver) === wokenItemId
    ) {
      stretch = carriedOnStretch(stretch, rowsOfTurn(snapshot, itemId))
    }
    if (itemId === endedItemId) {
      break
    }
  }
  return stretch
}

/** The owner's posts stored between the line's request and the line, newest first, in every room of
 *  its group: the group has one sidebar row. */
function* groupOwnerPostsBefore(
  store: BotGroupStore,
  { groupId, sequence, rootSequence = 0 }: BotGroupMessage
): Generator<BotGroupMessage> {
  let post = store.ownerPostBetween(groupId, rootSequence, sequence)
  while (post) {
    yield post
    post = store.ownerPostBetween(groupId, rootSequence, post.sequence)
  }
}

/** Puts the answer Orca carried on through `ended` in the line its woken turn already posted. False
 *  where the line holds that end or a later one, as when an end is read again. */
function continueWokenLine(
  store: BotGroupStore,
  snapshot: GroupJournal,
  line: BotGroupMessage,
  ended: WokenTurnEnd,
  reply: string,
  items: AgentJournalRenderItem[]
): boolean {
  const [turn] = line.turns
  const held = turn?.frozenItems?.find(({ body }) => body.kind === 'turn')
  const end = turnRecord(snapshot, ended.itemId)
  // By the rows' own places: an end that finishes late holds a snapshot lacking the later one.
  if (!turn || turn.revoked || !held || !end || compareAgentJournalItems(held, end) >= 0) {
    return false
  }
  const { outcome: _outcome, durationMs: _durationMs, ...kept } = turn
  store.update({
    ...line,
    text: reply,
    turns: [
      {
        ...kept,
        reply,
        ...(ended.outcome !== undefined ? { outcome: ended.outcome } : {}),
        ...(ended.durationMs !== undefined ? { durationMs: ended.durationMs } : {}),
        frozenItems: frozenBotGroupTurnItems(items)
      }
    ]
  })
  return true
}

/**
 * Posts the reply of `wokenItemId`, a turn no send opened, as a new line of the member's in the room
 * it still sits in, under the request its newest room turn before it served. Where a person's post
 * steered into it, the line holds only the rows before the first such post, which answers from its
 * own row on; another member's post steered in takes nothing. One with no visible reply there, or
 * one the member's room, a person's Stop or the bot's removal has since left behind, posts nothing.
 * The line's turn is never delivered: it holds the reply and the rows it was read from. `ended` is
 * that turn, or a later one Orca carried it on in, whose answer goes on in the same line.
 */
export async function postWokenGroupReply(
  groups: BotGroupRuntime,
  intent: Pick<
    BotGroupReplyIntent,
    'sessionId' | 'groupId' | 'threadId' | 'endedAt' | 'after' | 'reply'
  >,
  snapshot: GroupJournal,
  wokenItemId: string,
  ended: WokenTurnEnd,
  takesOver: BotGroupTakesOver,
  isCurrent: () => boolean
): Promise<void> {
  const { sessionId, groupId, threadId } = intent
  const record = turnRecord(snapshot, wokenItemId)
  if (!ended.completed || record?.body.kind !== 'turn') {
    return
  }
  const { items, continuedBy } = wokenStretch(snapshot, wokenItemId, ended.itemId, takesOver)
  const finished = botGroupCompletedReply(items)
  if (!finished || isQuietBotResult(finished.text)) {
    return
  }
  const operationId = await readAgainIfCurrent(async () => {
    const host = await requireStructuredHost(groups.runtime, { refuseDuringShutdown: true })
    const reads = await host.journalReads(sessionId)
    return (await namesSendByAlias(reads, record))
      ? null
      : turnGroupOperation(groups, sessionId, reads, wokenItemId)
  }, isCurrent)
  if (!operationId || !isCurrent()) {
    return
  }
  const owner = groups.store.memberOf(sessionId)
  const source = groups.store.operationMessage(operationId)
  const served = source?.turns.find(
    (turn) => turn.operationId === operationId && turn.sessionId === sessionId
  )
  const bot = groups.runtime.bots.list().find((entry) => entry.id === served?.botId)
  if (
    !owner ||
    !source ||
    !served ||
    !bot ||
    owner.group.id !== groupId ||
    owner.threadId !== threadId ||
    source.groupId !== groupId ||
    source.threadId !== threadId ||
    owner.member.botId !== served.botId
  ) {
    return
  }
  const rootRequestId = source.rootRequestId ?? source.id
  const rootSequence = source.rootSequence ?? source.sequence
  // A person's Stop after the request it served ends what that request started, wakes included.
  if ((owner.member.stoppedThroughSequence ?? 0) >= rootSequence) {
    return
  }
  const id = wokenGroupReplyLineId(sessionId, record.body.turnId)
  const at = Math.max(1, finished.completedAt ?? intent.endedAt)
  let posted = false
  groups.store.transaction(() => {
    const saved = groups.store.message(id)
    if (saved) {
      posted = continueWokenLine(groups.store, snapshot, saved, ended, finished.text, items)
      if (posted) {
        const latest = { authorName: bot.name, text: finished.text, at }
        // An end noted before the line was stored holds an older `after` than the line's own place.
        // An owner's post the line reads before keeps the row, so `after` stays behind it then.
        const later = ownerPostAfterWokenTurn(saved, groupOwnerPostsBefore(groups.store, saved))
        const after = later
          ? Math.min(
              intent.after,
              groups.store.messages(groupId, 1, later.sequence)[0]?.sequence ?? 0
            )
          : Math.max(intent.after, saved.sequence)
        groups.store.setLatest(groupId, latest, { after, reply: intent.reply })
      }
      return
    }
    const line = groups.store.append({
      id,
      groupId,
      ...(threadId ? { threadId } : {}),
      rootRequestId,
      rootSequence,
      author: { kind: 'bot', id: bot.id, name: bot.name },
      // The reply, for readers of the line's text alone; the room line renders from the turn's.
      text: finished.text,
      createdAt: at,
      turns: [
        {
          operationId: id,
          botId: bot.id,
          botName: bot.name,
          avatar: bot.avatar,
          ...(bot.avatarColor ? { avatarColor: bot.avatarColor } : {}),
          ...(bot.avatarOutfit ? { avatarOutfit: bot.avatarOutfit } : {}),
          agent: bot.agent,
          sessionId,
          reply: finished.text,
          ...(continuedBy ? { continuedBy } : {}),
          ...(ended.outcome !== undefined ? { outcome: ended.outcome } : {}),
          ...(ended.durationMs !== undefined ? { durationMs: ended.durationMs } : {}),
          // No native operation stands behind this turn; its rows are kept for the room to show.
          frozenItems: frozenBotGroupTurnItems(items)
        }
      ]
    })
    // A turn a person's post took over ends in that post's reply, placed just after this one
    // (`settleReply`), so the row shows this reply only where that post's turn answered nothing.
    // One an owner's post came after, in any room of the group, leaves the row to that post: its
    // place stays before the post even where the post was stored before `after` was read.
    const next =
      continuedBy === undefined
        ? ownerPostAfterWokenTurn(line, groupOwnerPostsBefore(groups.store, line))
        : undefined
    const beforeNext = next
      ? (groups.store.messages(groupId, 1, next.sequence)[0]?.sequence ?? 0)
      : Infinity
    groups.store.setLatest(
      groupId,
      { authorName: bot.name, text: finished.text, at },
      continuedBy !== undefined || next
        ? { after: Math.min(intent.after, beforeNext), reply: intent.reply }
        : { post: line.sequence }
    )
    posted = true
  })
  if (posted) {
    groups.changed(groupId)
  }
  const line = groups.store.message(id)
  const turn = line?.turns[0]
  // A later end can go on in the line while this hand-off waits; only its reply wakes anyone then.
  const stillSaid = () => isCurrent() && groups.store.message(id)?.turns[0]?.reply === finished.text
  if (line && turn && stillSaid()) {
    await handOffGroupMentions(groups, line, turn, finished, stillSaid)
  }
}
