import { botGroupRemoteKey, type BotGroup, type BotGroupMessage } from '../../shared/bots/bot-group'
import type { BotGroupRemoteMember } from '../../shared/bots/bot-group-record-schema'
import { activeRoomOperation, type BoundCorrectionOwner } from './bot-group-correction-owner'
import { displayParent, type CorrectionReference } from './bot-group-correction-request'
import type { BotGroupRuntime } from './bot-group-runtime'
import { isGroupTurnStopped } from './bot-group-stopped-turn'

export function samePairedSeat(left: BotGroupRemoteMember, right: BotGroupRemoteMember): boolean {
  return (
    botGroupRemoteKey(left) === botGroupRemoteKey(right) &&
    left.chatSessionId === right.chatSessionId &&
    left.joinedAfter === right.joinedAfter
  )
}

function topicMessages(
  groups: BotGroupRuntime,
  target: CorrectionReference,
  history: BotGroupMessage[]
) {
  const branch = new Set([target.message.id])
  const children = new Map<string, string[]>()
  for (const message of history) {
    const parent = displayParent(groups.store, message)
    if (
      parent &&
      (parent.messageId !== target.message.id ||
        !target.operationId ||
        parent.operationId === target.operationId)
    ) {
      const siblings = children.get(parent.messageId) ?? []
      siblings.push(message.id)
      children.set(parent.messageId, siblings)
    }
  }
  for (const id of branch) {
    for (const child of children.get(id) ?? []) {
      branch.add(child)
    }
  }
  return history.filter(({ id }) => branch.has(id))
}

export async function readLocalActivity(room: BotGroup, binding: BoundCorrectionOwner) {
  const operations = await Promise.all(
    room.members.map(
      async (seat) =>
        [seat.sessionId, await activeRoomOperation(binding.host, seat.sessionId)] as const
    )
  )
  return new Map(operations)
}

export function runningOnTopic(
  groups: BotGroupRuntime,
  room: BotGroup,
  target: CorrectionReference,
  history: BotGroupMessage[],
  activity: Awaited<ReturnType<typeof readLocalActivity>>,
  correctionOperationId: string
) {
  const topic = topicMessages(groups, target, history)
  const names = new Map(groups.runtime.bots.list().map((bot) => [bot.id, bot.name]))
  const running = room.members.flatMap((seat) => {
    const operationId = activity.get(seat.sessionId)?.operationId
    if (!operationId || operationId === correctionOperationId) {
      return []
    }
    for (const message of topic) {
      if (
        message.id === target.message.id &&
        target.operationId &&
        target.operationId !== operationId
      ) {
        continue
      }
      const turn = message.turns.find(
        (item) => item.operationId === operationId && item.sessionId === seat.sessionId
      )
      if (turn && !isGroupTurnStopped(groups, message, turn)) {
        return [
          {
            botId: seat.botId,
            name: names.get(seat.botId) ?? turn.botName,
            operationId,
            messageId: message.id,
            state: 'running' as const
          }
        ]
      }
    }
    return []
  })
  const remoteDeliveries = topic.flatMap((message) =>
    target.operationId && message.id === target.message.id
      ? []
      : (message.remoteAsks ?? [])
          .filter(
            (ask) =>
              !ask.reply &&
              !ask.stopped &&
              ask.state !== 'failed' &&
              room.remoteMembers?.some((seat) => samePairedSeat(seat, ask))
          )
          .map((ask) => ({
            botId: botGroupRemoteKey(ask),
            name: ask.name,
            messageId: message.id,
            state: ask.state
          }))
  )
  return { running, remoteDeliveries }
}
