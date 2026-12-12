import { botGroupRoom, type BotGroup, type BotGroupMember } from '../../shared/bots/bot-group'

export type StoredMember = { group: BotGroup; member: BotGroupMember; threadId: string | undefined }

export function findBotGroupMember(
  groups: readonly BotGroup[],
  matches: (member: BotGroupMember) => boolean
): StoredMember | null {
  for (const group of groups) {
    for (const threadId of [undefined, ...(group.threads ?? []).map((thread) => thread.id)]) {
      const room = botGroupRoom(group, threadId)
      const member = room.members.find(matches)
      if (member) {
        return { group: room, member, threadId }
      }
    }
  }
  return null
}
