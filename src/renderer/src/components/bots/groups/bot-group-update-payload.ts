import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'

type BotGroupAnnouncementHostMode = 'checking' | 'editable' | 'unsupported'

export function botGroupAnnouncementHostMode(
  hostVerified: boolean,
  hostTakesAnnouncement: boolean
): BotGroupAnnouncementHostMode {
  if (!hostVerified) {
    return 'checking'
  }
  return hostTakesAnnouncement ? 'editable' : 'unsupported'
}

export function mergeBotGroupAnnouncement(
  current: string,
  previous: string | undefined,
  refreshed: string | undefined
): string {
  return current.trim() === (previous ?? '') ? (refreshed ?? '') : current
}

export function botGroupUpdatePayload(input: {
  group: Pick<BotGroup, 'id' | 'revision'>
  name: string
  botIds: readonly string[]
  remoteBots?: RpcSendParams<'bots.groups.update'>['remoteBots']
  announcement: string
  hostTakesAnnouncement: boolean
}): RpcSendParams<'bots.groups.update'> {
  return {
    groupId: input.group.id,
    revision: input.group.revision,
    name: input.name.trim(),
    botIds: [...input.botIds],
    ...(input.remoteBots !== undefined ? { remoteBots: input.remoteBots } : {}),
    ...(input.hostTakesAnnouncement ? { announcement: input.announcement.trim() || null } : {})
  }
}
