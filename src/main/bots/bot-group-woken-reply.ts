// A member's turn that no message opened, as a background task's end wakes it, posts its reply to
// the room as a line of its own under the request its last room turn served.
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { parseAgentJournalItemKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { isQuietBotResult } from '../../shared/bot-quiet-result'
import {
  botGroupCompletedReply,
  BOT_GROUP_WOKEN_OPERATION_PREFIX,
  type BotGroupMessage
} from '../../shared/bots/bot-group'
import { ownerPostAfterWokenTurn } from '../../shared/bots/bot-group-room-order'
import { botGroupAnsweredOperation } from '../../shared/bots/bot-group-turn-operations'
import {
  rowsOfTurn,
  takeoverStretch,
  turnTakeovers,
  type BotGroupTakesOver
} from '../../shared/bots/bot-group-turn-takeovers'
import type { BotGroupReplyIntent } from '../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import { requireStructuredHost } from './bot-chat-session'
import { frozenBotGroupTurnItems } from './bot-group-frozen-turn-items'
import { handOffGroupMentions } from './bot-group-mention-handoffs'
import type { BotGroupRuntime } from './bot-group-runtime'
import type { BotGroupStore } from './bot-group-store'
import { turnGroupOperation } from './bot-group-turn-operation'

type WokenTurnEnd = {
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

/** Whether the member opened this turn on its own. A record naming another of Orca's sends had an
 *  opener this read lacks; one naming none is an older host's. */
export function isWokenGroupTurn(
  snapshot: Parameters<typeof botGroupAnsweredOperation>[0],
  turnItemId: string
): boolean {
  const turn = snapshot.items.find((item) => item.itemId === turnItemId)?.body
  const opener = turn?.kind === 'turn' ? turn.userItemId : undefined
  return (
    (opener === undefined ||
      opener === turnItemId ||
      parseAgentJournalItemKey(opener)?.provider !== 'orca') &&
    !botGroupAnsweredOperation(snapshot, turnItemId)
  )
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

/**
 * Posts the reply of `ended`, a turn no send opened, as a new line of the member's in the room it
 * still sits in, under the request its newest room turn before it served. Where a person's post
 * steered into it, the line holds only the rows before the first such post, which answers from its
 * own row on; another member's post steered in takes nothing. One with no visible reply there, or
 * one the member's room, a person's Stop or the bot's removal has since left behind, posts nothing.
 * The line's turn is never delivered: it holds the reply and the rows it was read from.
 */
export async function postWokenGroupReply(
  groups: BotGroupRuntime,
  intent: Pick<
    BotGroupReplyIntent,
    'sessionId' | 'groupId' | 'threadId' | 'endedAt' | 'after' | 'reply'
  >,
  snapshot: {
    items: readonly AgentJournalRenderItem[]
    submissions: readonly AgentJournalSubmission[]
  },
  ended: WokenTurnEnd,
  takesOver: BotGroupTakesOver,
  isCurrent: () => boolean
): Promise<void> {
  const { sessionId, groupId, threadId } = intent
  if (!ended.completed) {
    return
  }
  const rows = rowsOfTurn(snapshot, ended.itemId)
  const takeovers = turnTakeovers(snapshot, ended.itemId, rows, undefined, takesOver)
  const { items, continuedBy } = takeoverStretch(rows, ended.itemId, takeovers, null)
  const finished = botGroupCompletedReply(items)
  if (!finished || isQuietBotResult(finished.text)) {
    return
  }
  const operationId = await readAgainIfCurrent(async () => {
    const host = await requireStructuredHost(groups.runtime, { refuseDuringShutdown: true })
    return turnGroupOperation(groups, sessionId, await host.journalReads(sessionId), ended.itemId)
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
  const id = wokenGroupReplyLineId(sessionId, ended.turnId)
  const at = Math.max(1, finished.completedAt ?? intent.endedAt)
  let posted = false
  groups.store.transaction(() => {
    if (groups.store.message(id)) {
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
  if (line && turn && isCurrent()) {
    await handOffGroupMentions(groups, line, turn, finished, isCurrent)
  }
}
