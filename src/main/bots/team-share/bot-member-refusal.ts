import {
  BOT_MEMBER_REFUSED,
  BOT_TEAM_PAUSED,
  botMemberRefusalText,
  type BotMemberRefusal,
  type BotTeamPausedRefusal
} from '#shared/bots/sharing/bot-share-role'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import { hostOwnerName } from './bot-share-scoped-view'

/** What a Member is told about anything only an Admin does, with whom to ask. */
export function botMemberRefusal(
  runtime: { parts: { bots: Pick<RuntimeBotsPart, 'records'> } },
  botId: string
): { message: string; data: BotMemberRefusal } {
  const admins = runtime.parts.bots.records.shareRoles.adminNames(botId, hostOwnerName())
  return { message: botMemberRefusalText(admins), data: { reason: BOT_MEMBER_REFUSED, admins } }
}

/** Why a paused share's call is refused. Only people who have the bot through its team are ever paused,
 *  so nobody else learns who is on it. */
export function botTeamPausedRefusal(
  runtime: { parts: { bots: Pick<RuntimeBotsPart, 'records' | 'getConnectorCloud'> } },
  botId: string
): BotTeamPausedRefusal {
  const { records } = runtime.parts.bots
  const left = records.shareRoles.ownerLeft(botId)
  // As the share itself names its owner.
  const owner = left && runtime.parts.bots.getConnectorCloud()?.orcaAccountName()
  const bot = left && records.list().find(({ id }) => id === botId)?.name
  return {
    reason: BOT_TEAM_PAUSED,
    ...(left && owner && bot ? { ownerLeft: { ...left, owner, bot } } : {})
  }
}
