import { botQueueFollowUps } from '#shared/bots/settings/bot-follow-up-behavior'
import { botGroupTurnOperation } from '#shared/bots/groups/bot-group-turn-operations'
import {
  isBotGroupPersonPost,
  type BotGroupTakesOver
} from '#shared/bots/groups/bot-group-turn-takeovers'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group-schema'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { BotGroupRuntime } from './bot-group-runtime'
import { groupOperationTurn, isGroupTurnStopped } from './bot-group-stopped-turn'
import type { BotRunFields } from '../runs/bot-run-message-body'
import {
  sendAgentTurn,
  type StructuredSessionTurn,
  type StructuredSessionTurnOutcome,
  type StructuredSessionTurnSend
} from '../../runtime/orchestration/turn-delivery/send-agent-turn'
import type { AgentSessionWireRefusal } from '#shared/agent-session/failures/agent-session-wire-refusals'

/** A room post that takes over a turn it joins: a person's own post in that same room (any of the
 *  group's threads with `anyThread`, for readers of a whole group; a steer only joins its own). */
export function botGroupRoomTakesOver(
  groups: Pick<BotGroupRuntime, 'store'>,
  room: Pick<BotGroupMessage, 'groupId' | 'threadId'>,
  anyThread = false
): BotGroupTakesOver {
  const known = new Map<string, boolean>()
  return (operationId) => {
    let takes = known.get(operationId)
    if (takes === undefined) {
      const message = groups.store.operationMessage(operationId)
      takes =
        message !== null &&
        isBotGroupPersonPost(message) &&
        message.groupId === room.groupId &&
        (anyThread || message.threadId === room.threadId)
      known.set(operationId, takes)
    }
    return takes
  }
}

/** As `botGroupRoomTakesOver`, across all of a group's threads. */
export const groupTakesOver = (groups: Pick<BotGroupRuntime, 'store'>, groupId: string) =>
  botGroupRoomTakesOver(groups, { groupId, threadId: undefined }, true)

/** A person's post joins the member's running turn, rather than waiting behind it, when bot
 *  follow-ups don't queue, the agent takes input mid-turn, and that turn answers this room's person. */
async function personTurnToJoin(
  groups: BotGroupRuntime,
  host: StructuredAgentSessionHost,
  message: BotGroupMessage,
  sessionId: string,
  run: BotRunFields | undefined
): Promise<string | undefined> {
  if (
    run ||
    message.command ||
    message.orchestration !== undefined ||
    message.orchestrationStep !== undefined ||
    !isBotGroupPersonPost(message) ||
    (message.followUps ? message.followUps === 'queue' : queuesFollowUps(groups))
  ) {
    return undefined
  }
  const provider = host.deps.store.getRecord(sessionId)?.provider
  const steering =
    host.deps.adapter.steeringMode?.(sessionId) ??
    (provider ? host.deps.agents.capabilities(provider)?.steering : undefined)
  if (steering !== 'inject') {
    return undefined
  }
  const reads = await host.journalReads(sessionId)
  const running = await reads.runningRequest()
  if (running?.kind !== 'turn') {
    return undefined
  }
  const { snapshot } = await reads.operationWindow({
    caller: 'bot-group-follow-up-delivery',
    itemIds: [running.id],
    throughAnchoredTurns: true,
    turnShape: true
  })
  const opener = botGroupTurnOperation(snapshot, running.id)
  const opening = opener && groupOperationTurn(groups, sessionId, opener)
  if (
    !opening ||
    opening.message.groupId !== message.groupId ||
    opening.message.threadId !== message.threadId ||
    opening.message.sequence >= message.sequence ||
    opening.message.orchestration !== undefined ||
    opening.message.orchestrationStep !== undefined ||
    !isBotGroupPersonPost(opening.message) ||
    isGroupTurnStopped(groups, opening.message, opening.turn)
  ) {
    return undefined
  }
  return running.id
}

function queuesFollowUps(groups: Pick<BotGroupRuntime, 'runtime'>): boolean {
  try {
    return botQueueFollowUps(groups.runtime.parts.host.requireStore().getSettings())
  } catch {
    // A runtime without its store (tests, early startup) keeps queueing, as before.
    return true
  }
}

/** Sends a room turn, joining the running turn when `personTurnToJoin` allows; a failed read
 *  queues it. A replay after a restart may read the room differently, so when the host already
 *  holds the operation under the other mode, it is sent again in that mode. */
export async function sendGroupTurnInMode(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  run: BotRunFields | undefined,
  send: Omit<StructuredSessionTurnSend, 'host' | 'turn'> & {
    host: StructuredAgentSessionHost
    turn: Omit<StructuredSessionTurn, 'delivery'>
  }
): Promise<StructuredSessionTurnOutcome> {
  const { host, sessionId } = send
  const steerIntoTurnItemId = await personTurnToJoin(groups, host, message, sessionId, run).catch(
    () => undefined
  )
  const sendAs = (delivery: StructuredSessionTurn['delivery']) =>
    sendAgentTurn({
      ...send,
      turn: { ...send.turn, delivery, ...(delivery === 'now' ? { steerIntoTurnItemId } : {}) }
    })
  const outcome = await sendAs(steerIntoTurnItemId ? 'now' : 'queue')
  return outcome.kind === 'refused' && isReusedOperationRefusal(outcome.refusal)
    ? sendAs(steerIntoTurnItemId ? 'queue' : 'now')
    : outcome
}

function isReusedOperationRefusal(refusal: AgentSessionWireRefusal): boolean {
  return (
    refusal.code === 'agent_session_operation_conflict' &&
    refusal.details?.reason === 'operationIdReused'
  )
}
