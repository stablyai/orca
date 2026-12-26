import { createContext, useContext, useMemo } from 'react'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { selectFirstPaneTab, selectFocusedTab } from '@/lib/focused-chat-workers'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { NativeChatWebLinkSource } from '../../../native-chat/links/actions/use-native-chat-link-actions'
import type { AppState } from '@/store/types'
import { routeBotOpen, type RoutableBotHome } from '@/lib/workspace/ownership/route-bot-open'
import { isCurrentTabWindowWorkspace } from '@/lib/workspace/ownership/window-ownership-client'
import { isHttpLinkBackgroundOpen } from '@/lib/browser/navigation/http-link-browser-placement'
import { showBrowserOpenFailure } from '@/lib/browser/workspace/workspace-browser-open-failure-toast'
import { useBotGroupFileContexts } from '../../groups/BotGroupTranscriptOwner'
import { createBotItemOwnerRoute } from '../opening/bot-item-file-open'

const noFolders: never[] = []

/** An Item's web links open beside the workspace on screen when it runs on the bot's host;
 *  otherwise (another view, or another host's browser) they open from the bot's own folder. */
export function resolveBotItemWebLinkSource(
  state: AppState,
  botHostId: ExecutionHostId
): NativeChatWebLinkSource | null {
  const worktreeId = state.activeWorktreeId
  if (
    state.activeView !== 'terminal' ||
    !worktreeId ||
    getKnownExecutionHostIdForWorktree(state, worktreeId) !== botHostId
  ) {
    return null
  }
  return { worktreeId, sourceTabId: selectFocusedTab(state, worktreeId)?.id }
}

/** The item view has no tab of its own, so files open beside the first pane of the workspace they
 *  land in, whichever pane has focus: the group room's home in its panel, else the bot's. */
export function useBotItemViewFileContext(bot: Bot) {
  const home = (useBotItemRoom(bot) ?? bot).folderWorkspaceId
  const homeKey = folderWorkspaceKey(home)
  const sourceTabId = useAppStore((state) => selectFirstPaneTab(state, homeKey)?.id ?? '')
  const context = useBotItemFileContext(bot, sourceTabId)
  return useMemo(
    () =>
      context && {
        ...context,
        fileLinkContext: {
          ...context.fileLinkContext,
          // Web links keep opening beside the focused pane.
          resolveWebLinkSource: (state: AppState) =>
            resolveBotItemWebLinkSource(state, bot.hostId) ?? {
              ...context.fileLinkContext,
              sourceTabId: selectFocusedTab(state, homeKey)?.id
            }
        }
      },
    [context, homeKey, bot.hostId]
  )
}

/** A group's panel: its members' items open beside the room, as the room's chat links do. */
export const BotItemRoomContext = createContext<RoutableBotHome | null>(null)

/** The room an item opens beside: only on this computer, whose editor reads a member's file in the
 *  room directly. A paired room would need a host grant (not every host, size or type has one), and
 *  a member on another host has no folder there. */
function useBotItemRoom(bot: RoutableBotHome): RoutableBotHome | undefined {
  const room = useContext(BotItemRoomContext)
  return room?.hostId === LOCAL_EXECUTION_HOST_ID && bot.hostId === room.hostId ? room : undefined
}

export function useBotItemFileContext(bot: RoutableBotHome, sourceTabId = '') {
  const { id, hostId, folderWorkspaceId } = bot
  const room = useBotItemRoom(bot)
  const member = useMemo(() => [{ id, folderWorkspaceId }], [id, folderWorkspaceId])
  const context = useBotGroupFileContexts(room ? member : noFolders, room ?? bot, sourceTabId).get(
    id
  )
  return useMemo(() => {
    if (!context || room) {
      return context
    }
    const ownerBot = { id, hostId, folderWorkspaceId }
    const openInOwnerWindow = createBotItemOwnerRoute(ownerBot, false)
    const openWebInOwnerWindow = (url: string) => {
      if (isCurrentTabWindowWorkspace(folderWorkspaceKey(folderWorkspaceId), hostId)) {
        return false
      }
      const background = isHttpLinkBackgroundOpen(useAppStore.getState())
      return routeBotOpen(ownerBot, { kind: 'web', url, background }, (ok) => {
        if (!ok) {
          showBrowserOpenFailure(null)
        }
      })
    }
    return {
      ...context,
      ownerBot,
      fileLinkContext: { ...context.fileLinkContext, openInOwnerWindow, openWebInOwnerWindow }
    }
  }, [context, room, id, hostId, folderWorkspaceId])
}
