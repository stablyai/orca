import {
  activateAiVaultStructuredSession,
  structuredSessionOpenFeedback
} from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { findChatTabOnHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { settledStructuredAgentSessionTabRetirement } from '@/runtime/native-chat/tab-retirement/structured-agent-session-host-tab-retirement'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import type { ClosedChatTabSnapshot } from '@/store/slices/tabs/recently-closed-chat-tabs'
import { restoreRecentlyClosedTabPosition } from '@/store/slices/tabs/recently-closed-tab-position'

/** `gone`: its host no longer has the chat. `failed`: the user was told, with Retry where it may help.
 *  `superseded`: the user moved on first, so nothing was shown. */
export type ClosedChatReopen = 'opened' | 'gone' | 'failed' | 'superseded'

/** Shows the same conversation again, as opening it from Session History does, where its tab was. */
export async function reopenClosedChatTab(
  worktreeId: string,
  chat: ClosedChatTabSnapshot,
  current?: () => boolean
): Promise<ClosedChatReopen> {
  const target = ipcOrRuntimeTargetForHostId(chat.executionHostId) ?? undefined
  const intent = watchChatOpenIntent()
  let failure: Exclude<ClosedChatReopen, 'opened'> = 'failed'
  try {
    if (target) {
      // A close the host is still running would take the reopened tab with it.
      await settledStructuredAgentSessionTabRetirement(target, worktreeId, chat.sessionId)
    }
    if (intent.moved() || current?.() === false) {
      return 'superseded'
    }
    const opened = await activateAiVaultStructuredSession(
      {
        structuredSession: { sessionId: chat.sessionId, workspaceId: worktreeId },
        agent: chat.agent,
        executionHostId: chat.executionHostId
      },
      {
        current,
        feedback: {
          ...structuredSessionOpenFeedback,
          // The next closed tab reopens instead.
          gone: () => {
            failure = 'gone'
          }
        },
        onSuperseded: () => {
          failure = 'superseded'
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
  const state = useAppStore.getState()
  const tab = findChatTabOnHost(state, worktreeId, chat.sessionId, chat.executionHostId)
  if (!tab) {
    // Its host opened it in the workspace it has since moved to.
    return 'opened'
  }
  restoreRecentlyClosedTabPosition(useAppStore.getState, worktreeId, tab, chat.position)
  if (chat.color && tab.color !== chat.color) {
    state.setTabColor(tab.id, chat.color, { recordInteraction: false })
  }
  return 'opened'
}
