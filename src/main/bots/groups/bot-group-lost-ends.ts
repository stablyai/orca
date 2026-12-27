// Ends a crash kept from being saved, found in each member's own last turns.
import {
  botGroupRoomMembers,
  botGroupTurnEndFields,
  botGroupWokenOperation,
  type BotGroup
} from '#shared/bots/groups/bot-group'
import {
  botGroupAnsweredOperation,
  ownTurnOpener
} from '#shared/bots/groups/bot-group-turn-operations'
import type { BotGroupReplyIntent } from '../../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import { requireStructuredHost } from '../chats/bot-chat-session'
import { botGroupRoomTakesOver } from './bot-group-follow-up-delivery'
import type { BotGroupRuntime } from './bot-group-runtime'

const LAST_TURNS = 6

type LostEnd = Omit<BotGroupReplyIntent, 'after' | 'reply'>

/** Notes each such end as its own call would have, oldest first; the reply recovery saves them.
 *  Looks at all members, or `only` these, and returns those whose chat could not be read. */
export async function noteLostGroupEnds(
  groups: BotGroupRuntime,
  isCurrent: () => boolean,
  only?: ReadonlySet<string>
): Promise<ReadonlySet<string>> {
  const lost: LostEnd[] = []
  const unread = new Set<string>()
  for (const group of groups.store.list()) {
    for (const seat of groups.pendingHomes.has(group.id) ? [] : seats(group)) {
      if (!isCurrent()) {
        return unread
      }
      if (only?.has(seat.sessionId) === false) {
        continue
      }
      // One unreadable member keeps no other's answer.
      const ends = await lostEnds(groups, { groupId: group.id, ...seat }).catch(console.warn)
      lost.push(...(ends ?? []))
      if (!ends) {
        unread.add(seat.sessionId)
      }
    }
  }
  for (const end of lost.toSorted((left, right) => left.endedAt - right.endedAt)) {
    const after = groups.store.roomMessages(end.groupId, end.threadId, 1)[0]?.sequence ?? 0
    groups.store.reserveReplyIntent({ ...end, after, reply: groups.store.reserveReplyOrder() })
  }
  return unread
}

async function lostEnds(
  groups: BotGroupRuntime,
  seat: Pick<LostEnd, 'groupId' | 'threadId' | 'sessionId'>
): Promise<LostEnd[]> {
  const host = await requireStructuredHost(groups.runtime, { refuseDuringShutdown: true })
  const reads = await host.journalReads(seat.sessionId)
  const { snapshot } = await reads.operationWindow({
    latestTurns: LAST_TURNS,
    withoutToolOutput: true
  })
  const takesOver = botGroupRoomTakesOver(groups, seat)
  // Reports from before answers were saved this way stay as that release left them.
  const lines = groups.store.roomMessages(seat.groupId, seat.threadId, 40)
  const since = lines.find(({ turns }) => turns.some(({ placed }) => placed))?.createdAt
  let savesEnds = false
  return snapshot.items.flatMap((item) => {
    const { itemId, body, observedAt } = item
    if (body.kind !== 'turn' || body.state === 'running') {
      return []
    }
    const operationId =
      botGroupAnsweredOperation(snapshot, itemId, takesOver) ??
      botGroupWokenOperation(seat.sessionId, itemId)
    const message = groups.store.operationMessage(operationId)
    const turn = message?.turns.find(
      (turn) => turn.operationId === operationId && turn.sessionId === seat.sessionId
    )
    savesEnds ||= turn?.placed === true || (since !== undefined && observedAt >= since)
    const lost = turn
      ? (turn.placed || message?.mailFollowUp) &&
        turn.reply === undefined &&
        !turn.error &&
        !turn.revoked
      : savesEnds && ownTurnOpener(snapshot, itemId) !== null
    // Its row's own time is when it started.
    const { endedAt = observedAt } = botGroupTurnEndFields(item)
    return lost ? [{ ...seat, turnId: body.turnId, endedAt }] : []
  })
}

function seats(group: BotGroup) {
  return botGroupRoomMembers(group).flatMap((members, index) =>
    members.map(({ sessionId }) => ({
      sessionId,
      threadId: index === 0 ? undefined : group.threads?.[index - 1]?.id
    }))
  )
}
