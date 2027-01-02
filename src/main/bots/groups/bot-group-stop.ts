import { botGroupRemoteKey, botGroupRoom } from '#shared/bots/groups/bot-group'
import { structuredAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { requireStructuredHost } from '../chats/bot-chat-session'
import type { BotGroupRuntime } from './bot-group-runtime'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import { abortRemoteAsks, linesInFlight } from './bot-group-remote'
import { recordTurnError, stoppedGroupQueuedMessage } from './bot-group-stopped-turn'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'

/** The cutoff and the cancels are one room operation, so a send at the new revision cannot start
 *  a turn that a late cancel then stops. */
export function stopBotGroup(
  groups: BotGroupRuntime,
  groupId: string,
  botId?: string,
  threadId?: string
) {
  return runKeyedSerializedOperation(groups.queues, groupId, async () => {
    const group = groups.store.get(groupId)
    const previous = botGroupRoom(group, threadId)
    const sequence = groups.store.roomMessages(groupId, threadId, 1)[0]?.sequence ?? 0
    const stopping = (member: { botId: string }) => !botId || member.botId === botId
    const members = previous.members.map((member) =>
      stopping(member) ? { ...member, stoppedThroughSequence: sequence } : member
    )
    // Remote members can't be stopped from here: their unanswered asks only say so, and one still
    // being handed over is not sent.
    const lines = [
      ...linesInFlight(groups, groupId, threadId),
      ...groups.store.roomMessages(groupId, threadId, 40)
    ]
    const stoppedRequestIds: string[] = []
    for (const message of new Map(lines.map((line) => [line.id, line])).values()) {
      const stops = (ask: NonNullable<typeof message.remoteAsks>[number]) =>
        !ask.reply && !ask.stopped && stopping({ botId: botGroupRemoteKey(ask) })
      if (message.remoteAsks?.some(stops)) {
        groups.store.update({
          ...message,
          remoteAsks: message.remoteAsks.map((ask) => {
            if (!stops(ask)) {
              return ask
            }
            stoppedRequestIds.push(ask.requestId)
            return { ...ask, stopped: true as const }
          })
        })
      }
    }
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
    abortRemoteAsks(stoppedRequestIds)
    groups.changed(group.id)
    const host = await requireStructuredHost(groups.runtime)
    const stopped = previous.members.filter(stopping)
    const cancelled = await Promise.all(
      stopped.map(({ sessionId }) =>
        host.mutations.cancel(
          { callerKey: `bot-group-stop:${groupId}` },
          {
            envelope: {
              sessionId,
              clientOperationId: mintAgentSessionOperationId(Date.now()),
              expectedRuntimeFence:
                host.deps.store.requireWritableRecord(sessionId).lease.runtimeFence,
              payloadFingerprint: structuredAgentSessionPayloadFingerprint({
                method: 'agentSession.cancel',
                sessionId,
                fields: {}
              })
            }
          }
        )
      )
    )
    await returnStoppedQueuedCards(
      groups,
      host,
      stopped.map(({ sessionId }) => sessionId),
      group.id
    )
    return cancelled
  })
}

/** A queued card of a stopped turn returns as stopped, and its room turn reads not started: both at the Stop. */
async function returnStoppedQueuedCards(
  groups: BotGroupRuntime,
  host: StructuredAgentSessionHost,
  sessionIds: readonly string[],
  groupId: string
): Promise<void> {
  let returned = false
  for (const sessionId of sessionIds) {
    const { journal } = await host.conversation(sessionId)
    const stopped = (await journal.queuedMessages.list()).flatMap((card) => {
      const message =
        card.state === 'waiting'
          ? stoppedGroupQueuedMessage(groups, sessionId, card.messageId)
          : undefined
      return message ? [{ message, operationId: card.messageId, command: card.body.command }] : []
    })
    if (stopped.length === 0) {
      continue
    }
    const { posts = [], commands = [] } = Object.groupBy(stopped, ({ command }) =>
      command ? 'commands' : 'posts'
    )
    await journal.queuedMessages.returnStopped(posts.map(({ operationId }) => operationId))
    await journal.queuedMessages.withdraw(commands.map(({ operationId }) => operationId))
    for (const { message, operationId } of stopped) {
      recordTurnError(groups, message.id, operationId, new BotFailureError('groupTurnInactive'))
    }
    returned = true
  }
  if (returned) {
    groups.changed(groupId)
  }
}
