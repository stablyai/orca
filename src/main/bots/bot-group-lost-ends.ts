// Ends a crash kept from being saved, found in each member's own last turns.
import { botGroupRoomMembers, type BotGroup } from '../../shared/bots/bot-group'
import {
  botGroupAnsweredOperation,
  startedByItself
} from '../../shared/bots/bot-group-turn-operations'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { BotGroupReplyIntent } from '../runtime/orchestration/db/bot-groups/bot-group-reply-intents-db'
import { requireStructuredHost } from './bot-chat-session'
import { botGroupRoomTakesOver } from './bot-group-follow-up-delivery'
import type { BotGroupRuntime } from './bot-group-runtime'

const LAST_TURNS = 6

export class UnreadGroupMemberError extends Error {}

export async function* lostGroupEnds(
  groups: BotGroupRuntime,
  isCurrent: () => boolean
): AsyncGenerator<Pick<BotGroupReplyIntent, 'sessionId' | 'turnId' | 'groupId' | 'threadId'>> {
  let unread: { cause: unknown } | undefined
  for (const group of groups.store.list()) {
    // Ends from before answers were saved this way stay as that release left them.
    const since = groups.pendingHomes.has(group.id)
      ? undefined
      : groups.store.endsSavedSince(group.id)
    if (since === undefined) {
      continue
    }
    for (const { threadId, sessionId } of seats(group)) {
      if (!isCurrent()) {
        return
      }
      const host = await requireStructuredHost(groups.runtime, { refuseDuringShutdown: true })
      const window = await lastTurns(host, sessionId).catch((error: unknown) => {
        unread = { cause: error }
      })
      if (!window) {
        continue
      }
      const { snapshot } = window
      const takesOver = botGroupRoomTakesOver(groups, { groupId: group.id, threadId })
      for (const { itemId, body, observedAt } of snapshot.items) {
        if (body.kind !== 'turn' || body.state === 'running') {
          continue
        }
        const operationId = botGroupAnsweredOperation(snapshot, itemId, takesOver)
        const message = groups.store.operationMessage(operationId ?? itemId)
        const turn = message?.turns.find((turn) => turn.operationId === operationId)
        const lost = message
          ? (turn?.placed || message.mailFollowUp) &&
            turn?.reply === undefined &&
            !turn?.error &&
            !turn?.revoked
          : observedAt >= since && startedByItself(snapshot, itemId)
        if (lost) {
          yield { sessionId, turnId: body.turnId, groupId: group.id, threadId }
        }
      }
    }
  }
  if (unread) {
    throw new UnreadGroupMemberError('Could not read every group member.', unread)
  }
}

async function lastTurns(host: StructuredAgentSessionHost, sessionId: string) {
  const reads = await host.journalReads(sessionId)
  return reads.operationWindow({ latestTurns: LAST_TURNS, withoutToolOutput: true })
}

function seats(group: BotGroup) {
  return botGroupRoomMembers(group).flatMap((members, index) =>
    members.map(({ sessionId }) => ({
      sessionId,
      threadId: index === 0 ? undefined : group.threads?.[index - 1]?.id
    }))
  )
}
