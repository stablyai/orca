// Opening a chat the window was asked to focus and has no tab to show for: a group member's as its room.
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { writeNativeChatViewMemory } from '@/components/native-chat/pane/ownership/native-chat-view-memory'
import { roomTab, roomTabIsElsewhere } from '@/lib/bot-group-catalog'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import { botGroupRoomOfRow } from '@/lib/bot-group-room-history'
import { readBotGroupsForOpen } from '@/lib/bot-group-list'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { useAppStore } from '../../../store/index'

/** Asks the member's room for its newest posts, if that room is now in front in this window. */
function showLatestInFrontRoom(session: Parameters<typeof botGroupRoomOfRow>[1]): void {
  const room = botGroupRoomOfRow(readBotGroupsOnHost(LOCAL_EXECUTION_HOST_ID) ?? [], session)
  const state = useAppStore.getState()
  const tab = room && roomTab(state, room.group, room.roomId)
  if (tab && tab === selectFrontTab(state) && !roomTabIsElsewhere(room.group, tab.id)) {
    const viewTab = { tabId: tab.id, worktreeId: tab.worktreeId }
    writeNativeChatViewMemory(viewTab, 'bot-group-show-latest', {})
  }
}

/** Opens a member chat's room, deciding on a fresh group list: one that no room holds is shown as
 *  any other chat is. Does neither if the person went elsewhere while the list was read. */
export async function openMemberRoomOr(
  sessionId: string,
  worktreeId: string,
  showLatest: boolean,
  showAsChat: () => void
): Promise<void> {
  const intent = watchChatOpenIntent()
  const groups = await readBotGroupsForOpen(LOCAL_EXECUTION_HOST_ID)
  const moved = intent.moved()
  intent.stop()
  if (moved) {
    return
  }
  const session = { structuredSession: { sessionId, workspaceId: worktreeId } }
  if (!groups || botGroupRoomOfRow(groups, session)) {
    openLikeSessionHistory(sessionId, worktreeId, showLatest)
  } else {
    showAsChat()
  }
}

/** Opens a chat the way Session History opens one: a group member's as its room. */
export function openLikeSessionHistory(
  sessionId: string,
  worktreeId: string,
  showLatest: boolean
): void {
  void import('@/lib/agent-session/open/activate-ai-vault-structured-session')
    .then(async ({ activateAiVaultStructuredSession }) => {
      const session = { structuredSession: { sessionId, workspaceId: worktreeId } }
      if ((await activateAiVaultStructuredSession(session)) && showLatest) {
        showLatestInFrontRoom(session)
      }
    })
    .catch(() => {})
}
