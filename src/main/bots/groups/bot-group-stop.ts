import { botGroupRemoteKey, botGroupRoom, type BotGroupTurn } from '#shared/bots/groups/bot-group'
import { structuredAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { requireStructuredHost } from '../chats/bot-chat-session'
import type { BotGroupRuntime } from './bot-group-runtime'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import {
  groupOperationTurn,
  recordTurnError,
  stoppedGroupQueuedMessage
} from './bot-group-stopped-turn'
import {
  advanceGroupOrchestration,
  cancelOrchestrationRunByMessageId,
  cancelRoomOrchestrations
} from './bot-group-orchestration'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'

type PendingOrchestrationStop = {
  messageId: string
  turn: Pick<BotGroupTurn, 'operationId' | 'botId' | 'botName'>
}

function cancelSession(host: StructuredAgentSessionHost, groupId: string, sessionId: string) {
  return host.mutations.cancel(
    { callerKey: `bot-group-stop:${groupId}` },
    {
      envelope: {
        sessionId,
        clientOperationId: mintAgentSessionOperationId(Date.now()),
        expectedRuntimeFence: host.deps.store.requireWritableRecord(sessionId).lease.runtimeFence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.cancel',
          sessionId,
          fields: {}
        })
      }
    }
  )
}

/** The cutoff and the cancels are one room operation, so a send at the new revision cannot start
 *  a turn that a late cancel then stops. When `messageId` is set, only that orchestration run stops. */
export async function stopBotGroup(
  groups: BotGroupRuntime,
  groupId: string,
  botId?: string,
  threadId?: string,
  messageId?: string
) {
  let pendingAdvances: PendingOrchestrationStop[] = []
  let returnedOrchestrated: PendingOrchestrationStop[] = []
  const cancelled = await runKeyedSerializedOperation(groups.queues, groupId, async () => {
    const group = groups.store.get(groupId)
    const previous = botGroupRoom(group, threadId)
    if (messageId) {
      const { stoppedBotIds, stoppedOperationIds } = cancelOrchestrationRunByMessageId(
        groups,
        groupId,
        threadId,
        messageId
      )
      if (stoppedBotIds.length === 0 && stoppedOperationIds.length === 0) {
        return []
      }
      const host = await requireStructuredHost(groups.runtime)
      const targetMembers = previous.members.filter((member) =>
        stoppedBotIds.includes(member.botId)
      )
      const opFilter = new Set(stoppedOperationIds)
      const result = await Promise.all(
        targetMembers.map(({ sessionId }) => cancelSession(host, groupId, sessionId))
      )
      await returnStoppedQueuedCards(
        groups,
        host,
        targetMembers.map(({ sessionId }) => sessionId),
        group.id,
        opFilter
      )
      return result
    }

    const sequence = groups.store.roomMessages(groupId, threadId, 1)[0]?.sequence ?? 0
    const stopping = (member: { botId: string }) => !botId || member.botId === botId
    const members = previous.members.map((member) =>
      stopping(member) ? { ...member, stoppedThroughSequence: sequence } : member
    )
    // Remote members can't be stopped from here: their unanswered asks only say so.
    for (const message of groups.store.roomMessages(groupId, threadId, 40)) {
      const stops = (ask: NonNullable<typeof message.remoteAsks>[number]) =>
        !ask.reply && !ask.stopped && stopping({ botId: botGroupRemoteKey(ask) })
      if (message.remoteAsks?.some(stops)) {
        groups.store.update({
          ...message,
          remoteAsks: message.remoteAsks.map((ask) =>
            stops(ask) ? { ...ask, stopped: true as const } : ask
          )
        })
      }
    }
    pendingAdvances = cancelRoomOrchestrations(groups, groupId, botId, threadId).advance
    groups.store.put({
      ...group,
      revision: group.revision + 1,
      ...(threadId
        ? {
            threads: group.threads?.map((thread) =>
              thread.id === threadId ? { ...thread, members } : thread
            )
          }
        : { members })
    })
    groups.changed(group.id)
    const host = await requireStructuredHost(groups.runtime)
    const stopped = previous.members.filter(stopping)
    const result = await Promise.all(
      stopped.map(({ sessionId }) => cancelSession(host, groupId, sessionId))
    )
    returnedOrchestrated = await returnStoppedQueuedCards(
      groups,
      host,
      stopped.map(({ sessionId }) => sessionId),
      group.id
    )
    return result
  })
  const seenOps = new Set<string>()
  for (const item of [...pendingAdvances, ...returnedOrchestrated]) {
    if (seenOps.has(item.turn.operationId)) {
      continue
    }
    seenOps.add(item.turn.operationId)
    void advanceGroupOrchestration(
      groups,
      item.messageId,
      item.turn,
      'stopped',
      null,
      groups.ownsDatabase,
      { reasonCode: 'stoppedByOwner' }
    )
  }
  return cancelled
}

/** A queued card of a stopped turn returns as stopped, and its room turn reads not started: both at the Stop. */
async function returnStoppedQueuedCards(
  groups: BotGroupRuntime,
  host: StructuredAgentSessionHost,
  sessionIds: readonly string[],
  groupId: string,
  operationIds?: ReadonlySet<string>
): Promise<PendingOrchestrationStop[]> {
  let returned = false
  const settled: PendingOrchestrationStop[] = []
  for (const sessionId of sessionIds) {
    const { journal } = await host.conversation(sessionId)
    const stopped = (await journal.queuedMessages.list()).flatMap((card) => {
      if (card.state !== 'waiting') {
        return []
      }
      if (operationIds) {
        if (!operationIds.has(card.messageId)) {
          return []
        }
        const found = groupOperationTurn(groups, sessionId, card.messageId)
        return found
          ? [{ message: found.message, turn: found.turn, command: card.body.command }]
          : []
      }
      const message = stoppedGroupQueuedMessage(groups, sessionId, card.messageId)
      const turn = message?.turns.find(
        (candidate) => candidate.operationId === card.messageId && candidate.sessionId === sessionId
      )
      return message && turn ? [{ message, turn, command: card.body.command }] : []
    })
    if (stopped.length === 0) {
      continue
    }
    const { posts = [], commands = [] } = Object.groupBy(stopped, ({ command }) =>
      command ? 'commands' : 'posts'
    )
    await journal.queuedMessages.returnStopped(posts.map(({ turn }) => turn.operationId))
    await journal.queuedMessages.withdraw(commands.map(({ turn }) => turn.operationId))
    for (const { message, turn } of stopped) {
      recordTurnError(
        groups,
        message.id,
        turn.operationId,
        new BotFailureError('groupTurnInactive')
      )
      settled.push({ messageId: message.id, turn })
    }
    returned = true
  }
  if (returned) {
    groups.changed(groupId)
  }
  return settled
}
