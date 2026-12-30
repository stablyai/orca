import { useEffect, useMemo } from 'react'
import { useAppStore } from '@/store'
import { isWorkspaceFlagSet } from '@/store/slices/workspace-attention/workspace-unread-flag-reads'
import { isOrcaWindowForegroundFocused } from '@/attention/orca-window-foreground-focus'
import { botHostTarget } from '@/lib/bot-hosts'
import { botHostHas } from '@/lib/bot-host-status'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { BOTS_GROUP_READS_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { BotGroup, BotGroupMessage } from '#shared/bots/groups/bot-group'
import { botGroupNews } from '#shared/bots/groups/bot-group-news'

/** An open room marks its chats read up to the replies it shows; the group's host then decides
 *  whether its dot goes. For an older host the open room clears it. */
export function useBotGroupRoomRead(
  group: BotGroup | undefined,
  roomId: string,
  messages: readonly BotGroupMessage[],
  isVisible: boolean
): void {
  const hostId = group?.hostId
  const workspaceId = group ? folderWorkspaceKey(group.folderWorkspaceId) : null
  const unread = useAppStore((s) => workspaceId !== null && isWorkspaceFlagSet(s, workspaceId))
  const shown = useMemo(() => JSON.stringify(botGroupNews(roomId, messages)), [roomId, messages])
  useEffect(() => {
    const send = async (): Promise<void> => {
      if (!isVisible || !hostId || !isOrcaWindowForegroundFocused()) {
        return
      }
      const news: ReturnType<typeof botGroupNews> = JSON.parse(shown)
      for (const [paneKey, at] of botHostHas(hostId, BOTS_GROUP_READS_RUNTIME_CAPABILITY)
        ? news
        : []) {
        const read = { paneKeys: [paneKey], read: true, upToTimestamp: at || 1 }
        await callRuntimeRpc(botHostTarget(hostId), 'agentActivity.setRead', read)
      }
    }
    const read = () => void send().catch(() => {})
    read()
    window.addEventListener('focus', read)
    return () => window.removeEventListener('focus', read)
  }, [hostId, isVisible, shown])
  useEffect(() => {
    if (unread && isVisible && workspaceId !== null && isOrcaWindowForegroundFocused()) {
      useAppStore
        .getState()
        .readOnScreenAttention(
          { workspaceIds: [workspaceId], targets: [] },
          { screenArrived: true }
        )
    }
  }, [unread, isVisible, workspaceId])
}
