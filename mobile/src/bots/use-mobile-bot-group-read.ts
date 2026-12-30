import { useMemo } from 'react'
import type { HostInstance } from 'react-native'
import type { BotGroupTranscript } from '#shared/bots/groups/bot-group-transcript'
import { botGroupNews } from '#shared/bots/groups/bot-group-news'
import { BOTS_GROUP_READS_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { sendAgentActivity } from '../agents/use-agent-activity-writes'
import { useReadOnScreen } from '../session/native-chat/status/use-mobile-chat-attention-read'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'

/** Marks a room's chats read up to the replies shown once its newest line is on screen; the group's
 *  host then decides whether its dot goes. */
export function useMobileBotGroupRead(
  client: RpcClient,
  roomId: string,
  room: BotGroupTranscript | null,
  visible: boolean,
  endMark: HostInstance | null
): void {
  const settles = useRouteCapability(BOTS_GROUP_READS_RUNTIME_CAPABILITY)
  const news = useMemo(
    () => (settles && visible && room ? botGroupNews(roomId, room.messages) : null),
    [settles, visible, room, roomId]
  )
  const send = async (): Promise<void> => {
    for (const [paneKey, at] of news ?? []) {
      await sendAgentActivity(client, [paneKey], { unread: false }, { upToTimestamp: at || 1 })
    }
  }
  useReadOnScreen(news && JSON.stringify(news), endMark, () => void send().catch(() => {}))
}
