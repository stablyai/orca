import {
  hasChatMoveRuns,
  readChatMoveRun,
  subscribeChatMoveRuns
} from '@/runtime/native-chat/chat-move-runs'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { SidebarThread } from '../thread-record'

/** The row of a chat that was at work when its move began stays working until the move ends: its
 *  agent stopped for the move, not for the person. */
export function useThreadWhileMoving(thread: SidebarThread): SidebarThread {
  const stopped = useAppViewExternalStore(subscribeChatMoveRuns, () => {
    const run = hasChatMoveRuns()
      ? readChatMoveRun(chatPaneKeySessionId(thread.paneKey) ?? '')
      : undefined
    return run?.working === true && !run.result
  })
  return stopped ? { ...thread, currentAgentState: 'working', currentAgentEntry: null } : thread
}
