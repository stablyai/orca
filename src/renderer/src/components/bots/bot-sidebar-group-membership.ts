import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { translate } from '@/i18n/i18n'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import { refreshBotHostGroups } from '@/lib/bot-group-list'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import { canRemoveBotGroupMember, type BotGroup } from '../../../../shared/bots/bot-group'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  blocksPick,
  groupMemberKeys,
  mixable,
  remoteRoster
} from './bot-group-members-dialog-roster'

const rosterWrites = new Map<string, Promise<void>>()

export function canCreateSidebarBotGroup(source: Bot, target: Bot): boolean {
  return (
    botRefKey(source) !== botRefKey(target) &&
    mixable(source.hostId) &&
    !blocksPick(target.hostId, {
      picked: false,
      pickHosts: new Set([source.hostId]),
      roomHere: false
    }) &&
    (source.hostId === target.hostId ||
      (!isPairedWebClientWindow() &&
        (source.hostId === LOCAL_EXECUTION_HOST_ID || target.hostId === LOCAL_EXECUTION_HOST_ID)))
  )
}

export function canAddSidebarGroupMember(group: BotGroup, bot: Bot): boolean {
  return (
    !groupMemberKeys(group).includes(botRefKey(bot)) &&
    (group.hostId === bot.hostId ||
      (!isPairedWebClientWindow() &&
        group.hostId === LOCAL_EXECUTION_HOST_ID &&
        group.members.length > 0 &&
        !blocksPick(bot.hostId, {
          picked: false,
          pickHosts: new Set([group.hostId]),
          roomHere: true
        })))
  )
}

export function canRemoveSidebarGroupMember(group: BotGroup, bot: Bot): boolean {
  return canRemoveBotGroupMember(group, bot.hostId)
}

export function changeSidebarGroupMembership(
  group: BotGroup,
  bot: Bot,
  adding: boolean
): Promise<void> {
  return runKeyedSerializedOperation(rosterWrites, botRefKey(group), async () => {
    const current = readBotGroupsOnHost(group.hostId)?.find(({ id }) => id === group.id)
    if (!current) {
      throw new Error(
        translate('bots.groups.sidebarGroupUnavailable', 'This group is unavailable.')
      )
    }
    const botKey = botRefKey(bot)
    const memberKeys = groupMemberKeys(current)
    if (memberKeys.includes(botKey) === adding) {
      return
    }
    if (!adding && !canRemoveSidebarGroupMember(current, bot)) {
      throw new Error(
        translate('bots.groups.keepHostBot', 'Keep at least one bot on the group’s computer.')
      )
    }

    const botIds = current.members.map(({ botId }) => botId)
    const roster =
      bot.hostId === current.hostId
        ? { botIds: adding ? [...botIds, bot.id] : botIds.filter((id) => id !== bot.id) }
        : {
            remoteBots: remoteRoster(
              adding ? [...memberKeys, botKey] : memberKeys.filter((key) => key !== botKey),
              adding ? [bot] : [],
              current
            )
          }
    try {
      await callBotRpc(current, 'bots.groups.update', {
        groupId: current.id,
        revision: current.revision,
        ...roster
      })
    } finally {
      await refreshBotHostGroups(current.hostId).catch(console.error)
    }
  })
}
