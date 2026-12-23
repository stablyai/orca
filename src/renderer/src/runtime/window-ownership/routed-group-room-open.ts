import { toast } from 'sonner'
import { botErrorText } from '@/components/bots/bot-presentation'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { BotGroupRoomUnavailableError, openBotGroupRoom } from '@/lib/bot-group-catalog'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import { refreshBotHostGroups } from '@/lib/bot-group-list'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import { findBotGroupRoom } from '../../../../shared/bots/bot-group'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

/** Opens the group room another window routed here, never sending it back; false when it is gone or superseded. */
export async function openRoutedGroupRoom(
  request: BotOpenRequest,
  roomId: string,
  signal?: AbortSignal
): Promise<boolean> {
  cancelPendingBotThreadOpen()
  const intent = watchChatOpenIntent()
  try {
    const find = () => findBotGroupRoom(readBotGroupsOnHost(request.hostId) ?? [], roomId)
    if (!find()) {
      await refreshBotHostGroups(request.hostId)
    }
    const room = find()
    if (
      !room ||
      room.group.id !== request.botId ||
      folderWorkspaceKey(room.group.folderWorkspaceId) !== request.homeWorkspaceKey ||
      signal?.aborted ||
      intent.moved()
    ) {
      return false
    }
    const label = botGroupRoomLabel(room.group, room.threadId)
    const current = () => !intent.moved()
    return await runFromOwnerRouting(() =>
      openBotGroupRoom(room.group, roomId, label, current, signal, 'shown')
    )
  } finally {
    intent.stop()
  }
}

/** The same open for a person in the sending window, which only learns that main delivered it. */
export async function showRoutedGroupRoom(request: BotOpenRequest, roomId: string): Promise<void> {
  try {
    await openRoutedGroupRoom(request, roomId)
  } catch (error) {
    if (!(error instanceof BotGroupRoomUnavailableError && error.userNotified)) {
      toast.error(botErrorText(error))
    }
  }
}
