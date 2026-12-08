import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { BotGroupMemberAgentMismatchError } from '../../shared/bots/bot-group-member-error'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { InvalidArgumentError } from '../runtime/rpc/core'
import { runtimeBotGroups, type BotGroupRuntime } from './bot-group-runtime'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

/** True for every non-group session, and for a group member session while it is still a member. */
export function botGroupSessionMembershipCurrent(
  runtime: OrcaRuntimeService,
  sessionId: string
): boolean {
  return (
    !isBotGroupMemberSession(sessionId) ||
    (runtimeBotGroups(runtime).store.memberOf(sessionId)?.member.retiring === undefined &&
      runtimeBotGroups(runtime).store.memberOf(sessionId) !== null)
  )
}

/** Any caller, a person or an agent, may operate a group member session while it is still a member. */
export function assertBotGroupSessionAccess(runtime: OrcaRuntimeService, sessionId: string): void {
  if (!botGroupSessionMembershipCurrent(runtime, sessionId)) {
    throw new Error('This bot is no longer a member of the group.')
  }
}

export function assertBotGroupSessionAgent(runtime: OrcaRuntimeService, sessionId: string): void {
  if (!isBotGroupMemberSession(sessionId)) {
    return
  }
  assertBotGroupMemberAgent(runtimeBotGroups(runtime), sessionId)
}

export function assertBotGroupMemberAgent(groups: BotGroupRuntime, sessionId: string): void {
  const found = groups.store.memberOf(sessionId)
  const bot = groups.runtime.bots.list().find((entry) => entry.id === found?.member.botId)
  const record = getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)
  if (!bot || !record || found?.member.retiring || record.provider !== bot.agent) {
    throw new BotGroupMemberAgentMismatchError()
  }
}

export const BOT_GROUP_ROOM_CARD_REFUSAL =
  "This card can't show in a group room, so none was shown. Ask your owner to request this in your Home chat."

/** A room draws only its members' turns, so a card written into a member's session would never show. */
export function refuseBotGroupRoomCard(sessionId: string): void {
  if (isBotGroupMemberSession(sessionId)) {
    throw new InvalidArgumentError(BOT_GROUP_ROOM_CARD_REFUSAL)
  }
}
