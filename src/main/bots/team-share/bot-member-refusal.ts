import {
  BOT_MEMBER_REFUSED,
  botMemberRefusalText,
  type BotMemberRefusal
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
