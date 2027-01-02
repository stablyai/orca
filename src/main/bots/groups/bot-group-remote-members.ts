import { botGroupRemoteKey, type BotGroup } from '#shared/bots/groups/bot-group'
import type { Bot } from '#shared/bot-types'

/** The members an @Name in a reply by `speakerId` (a bot id, or a remote member's key) can wake. */
export function otherMemberNames(
  group: Pick<BotGroup, 'members' | 'remoteMembers'>,
  bots: readonly Pick<Bot, 'id' | 'name' | 'paused'>[],
  speakerId: string
): string[] {
  return [
    ...bots.filter(
      (bot) =>
        bot.id !== speakerId &&
        !bot.paused &&
        group.members.some((member) => member.botId === bot.id)
    ),
    ...(group.remoteMembers ?? []).filter((member) => botGroupRemoteKey(member) !== speakerId)
  ].map(({ name }) => name)
}
