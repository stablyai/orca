import { canRemoveBotGroupMember, type BotGroup } from '../../../src/shared/bots/bot-group'
import { runKeyedSerializedOperation } from '../../../src/shared/concurrency/keyed-serialized-operations'
import { translate } from '../i18n/mobile-i18n'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { groupList, groupUpdate } from './bot-group-operations'

const linkWrites = new Map<string, Promise<void>>()

/** Every local member but the one leaving; remote members are untouched by a local-only save. */
export function remainingGroupBotIds(
  group: Pick<BotGroup, 'members'>,
  leavingBotId: string
): string[] {
  return group.members.map(({ botId }) => botId).filter((botId) => botId !== leavingBotId)
}

async function latestGroup(client: RpcClient, groupId: string): Promise<BotGroup> {
  const groups = groupList.interpret(await groupList.request(client, undefined)).groups
  const group = groups.find((candidate) => candidate.id === groupId)
  if (!group) {
    throw new Error(translate('bots.groups.sidebarGroupUnavailable', 'This group is unavailable.'))
  }
  return group
}

/** Removes only this group's link; the bot, its other groups and its folders stay. */
export function removeMobileGroupLink(
  client: RpcClient,
  groupId: string,
  botId: string,
  botHostId: string
): Promise<void> {
  return runKeyedSerializedOperation(linkWrites, groupId, async () => {
    const group = await latestGroup(client, groupId)
    if (!group.members.some((member) => member.botId === botId)) {
      return
    }
    if (!canRemoveBotGroupMember(group, botHostId)) {
      throw new Error(
        translate('bots.groups.keepHostBot', 'Keep at least one bot on the group’s computer.')
      )
    }
    groupUpdate.interpret(
      await groupUpdate.request(client, {
        groupId: group.id,
        revision: group.revision,
        botIds: remainingGroupBotIds(group, botId)
      })
    )
  })
}

/** Re-adds the bot to the latest roster, so a stale pre-removal snapshot can't drop newer members. */
export function addMobileGroupLink(
  client: RpcClient,
  groupId: string,
  botId: string
): Promise<void> {
  return runKeyedSerializedOperation(linkWrites, groupId, async () => {
    const group = await latestGroup(client, groupId)
    if (group.members.some((member) => member.botId === botId)) {
      return
    }
    groupUpdate.interpret(
      await groupUpdate.request(client, {
        groupId: group.id,
        revision: group.revision,
        botIds: [...group.members.map((member) => member.botId), botId]
      })
    )
  })
}
