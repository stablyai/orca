import {
  activateAiVaultStructuredSession,
  structuredSessionOpenFeedback
} from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { settledStructuredAgentSessionTabRetirement } from '@/runtime/native-chat/tab-retirement/structured-agent-session-host-tab-retirement'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import type { ClosedChatTabSnapshot } from '@/store/slices/tabs/recently-closed-chat-tabs'
import { restoreRecentlyClosedTabPosition } from '@/store/slices/tabs/recently-closed-tab-position'

/** `gone`: its host no longer has the chat. `unanswered`: it may still open on another try. */
export type ClosedChatReopen = 'opened' | 'gone' | 'refused' | 'unanswered'

/** Shows the same conversation again, as opening it from Session History does, where its tab was. */
export async function reopenClosedChatTab(
  worktreeId: string,
  chat: ClosedChatTabSnapshot
): Promise<ClosedChatReopen> {
  const target = ipcOrRuntimeTargetForHostId(chat.executionHostId) ?? undefined
  const intent = watchChatOpenIntent()
  let failure: Exclude<ClosedChatReopen, 'opened'> = 'unanswered'
  try {
    if (target) {
      // A close the host is still running would take the reopened tab with it.
      await settledStructuredAgentSessionTabRetirement(target, worktreeId, chat.sessionId)
    }
    if (intent.moved()) {
      return failure
    }
    const opened = await activateAiVaultStructuredSession(
      {
        structuredSession: { sessionId: chat.sessionId, workspaceId: worktreeId },
        agent: chat.agent,
        executionHostId: chat.executionHostId
      },
      {
        feedback: {
          ...structuredSessionOpenFeedback,
          // The next closed tab reopens instead.
          gone: () => {
            failure = 'gone'
          },
          hostCannotOpen: (agent) => {
            failure = 'refused'
            structuredSessionOpenFeedback.hostCannotOpen(agent)
          }
        },
        retry: () => reopenClosedChatTab(worktreeId, chat)
      },
      target
    )
    if (!opened) {
      return failure
    }
  } finally {
    intent.stop()
  }
  restoreRecentlyClosedTabPosition(useAppStore.getState, worktreeId, chat.sessionId, chat.position)
  const { unifiedTabsByWorktree, setTabColor } = useAppStore.getState()
  const tab = unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.entityId === chat.sessionId)
  if (tab && chat.color && tab.color !== chat.color) {
    setTabColor(tab.id, chat.color, { recordInteraction: false })
  }
  return 'opened'
}
