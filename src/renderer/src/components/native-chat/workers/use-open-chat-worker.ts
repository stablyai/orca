import { useBotForChat, useBotGroupForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { openOrchestrationWorker } from '@/lib/open-orchestration-worker'
import { openWorkerBesideChat } from '@/lib/worker-chat-panel'
import type { OrchestrationSessionWorker } from '#shared/orchestration-session-workers'

/** Opens a worker this chat started, beside it where the Activity panel can; null outside a chat. */
export function useOpenChatWorker(): ((worker: OrchestrationSessionWorker) => void) | null {
  const owner = useNativeChatVisualOwner()
  // A bot's or a group's Activity panel shows its items, never a worker's chat.
  const bot = useBotForChat(owner)
  const group = useBotGroupForWorkspace(owner?.worktreeId ?? null)
  if (!owner) {
    return null
  }
  return (worker) =>
    bot || group
      ? void openOrchestrationWorker(worker, owner.target)
      : openWorkerBesideChat(owner.sessionId, worker, owner.target)
}
