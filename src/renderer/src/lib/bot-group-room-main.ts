import { botGroupMainRoomId, findBotGroupRoom } from '../../../shared/bots/bot-group'
import { readBotGroups } from './bot-group-catalog-snapshot'
import { refreshBotHostGroups } from './bot-group-list'
import { callBotRpc } from './bot-hosts'

/** Marks one room of a bot group (the original room or a thread) as the group's main (default) chat. */
export async function setBotGroupMainRoom(roomId: string): Promise<void> {
  const place = findBotGroupRoom(readBotGroups(), roomId)
  if (!place) {
    return
  }
  const { group, threadId } = place
  if (botGroupMainRoomId(group) === roomId) {
    return
  }
  await callBotRpc(group, 'bots.groups.setMainThread', {
    groupId: group.id,
    ...(threadId ? { threadId } : {})
  })
  await refreshBotHostGroups(group.hostId)
}
