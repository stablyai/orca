// Ends a crash kept from being saved, found in each member's own last turns.
import { setTimeout as sleep } from 'node:timers/promises'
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
import { readStructuredJournal } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { requireStructuredHost } from '../chats/bot-chat-session'
import { botGroupRoomTakesOver } from './bot-group-follow-up-delivery'
import type { BotGroupRuntime } from './bot-group-runtime'

const LAST_TURNS = 6
const SECOND_READ_MS = 2_000

type LostEnd = Omit<BotGroupReplyIntent, 'after' | 'reply'>
type LostEndSeat = Pick<LostEnd, 'groupId' | 'threadId' | 'sessionId'>

/** Notes each such end as its own call would have, oldest first; the reply recovery saves them.
 *  A room with an unreadable chat waits for a second read; `saveNoted` saves the others before it. */
export async function noteLostGroupEnds(
  groups: BotGroupRuntime,
  isCurrent: () => boolean,
  saveNoted: () => Promise<unknown>
): Promise<void> {
  const chats: { seat: LostEndSeat; ends: LostEnd[] | void }[] = []
  for (const group of groups.store.list()) {
    for (const member of groups.pendingHomes.has(group.id) ? [] : seats(group)) {
      if (!isCurrent()) {
        return
      }
      const seat = { groupId: group.id, ...member }
      chats.push({ seat, ends: await lostEnds(groups, seat).catch(console.warn) })
    }
  }
  const unread = new Set(chats.flatMap(({ seat, ends }) => (ends ? [] : [seat.groupId])))
  note(
    groups,
    chats.flatMap(({ seat, ends }) => (ends && !unread.has(seat.groupId) ? ends : []))
  )
  if (!unread.size) {
    return
  }
  await saveNoted()
  await sleep(SECOND_READ_MS, undefined, { ref: false })
  const held: LostEnd[] = []
  for (const { seat, ends } of chats.filter(({ seat }) => unread.has(seat.groupId))) {
    if (!isCurrent()) {
      return
    }
    // All of the room's chats: an answer may have been saved meanwhile.
    // One unreadable member keeps no other's answer; the next start looks again.
    held.push(...((await lostEnds(groups, seat).catch(console.warn)) ?? ends ?? []))
  }
  note(groups, held)
}

function note(groups: BotGroupRuntime, ends: LostEnd[]): void {
  for (const end of ends.toSorted((left, right) => left.endedAt - right.endedAt)) {
    const after = groups.store.roomMessages(end.groupId, end.threadId, 1)[0]?.sequence ?? 0
    groups.store.reserveReplyIntent({ ...end, after, reply: groups.store.reserveReplyOrder() })
  }
}

async function lostEnds(groups: BotGroupRuntime, seat: LostEndSeat): Promise<LostEnd[]> {
  const host = await requireStructuredHost(groups.runtime, { refuseDuringShutdown: true })
  const windowAnchors = {
    caller: 'bot-group-lost-ends',
    includeUnansweredHistory: true,
    latestTurns: LAST_TURNS,
    withoutToolOutput: true
  } as const
  let { snapshot } = await readStructuredJournal(host, seat.sessionId, (reads) =>
    reads.operationWindow(windowAnchors)
  )
  // Settle a crashed running turn via cold open; idle unloaded seats stay closed.
  if (
    typeof host.hasSession === 'function' &&
    !host.hasSession(seat.sessionId) &&
    snapshot.items.some(({ body }) => body.kind === 'turn' && body.state === 'running')
  ) {
    const reads = await host.journalReads(seat.sessionId)
    snapshot = (await reads.operationWindow(windowAnchors)).snapshot
  }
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
