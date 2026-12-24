import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { useCallback, useMemo } from 'react'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { NativeChatSendNowContext } from '@/components/native-chat/messages/actions/native-chat-send-now-context'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { selectNativeChatForkSourceOpenable } from './native-chat-fork-source-openable'
import { openDesktopStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import {
  NativeChatForkContext,
  NativeChatForkedFromContext,
  NativeChatSideChatForkPointContext
} from '@/components/native-chat/messages/actions/native-chat-fork-context'
import { NativeChatRewindContext } from '@/components/native-chat/messages/actions/native-chat-rewind-context'
import { useNativeChatTabOwnerWorktreeId } from '@/components/native-chat/pane/ownership/use-native-chat-tab-owner'
import type { NativeChatStructuredViewProps } from '@/components/native-chat/native-chat-view-types'
import type { NativeChatRewindSurface } from '@/components/native-chat/messages/actions/use-native-chat-rewind-host'
import type { NativeChatPaneForks } from '@/components/native-chat/messages/actions/use-native-chat-fork'
import {
  NativeChatWaitingAgentMailContext,
  NativeChatWaitingAgentMailRowsContext,
  type NativeChatWaitingAgentMail
} from '@/components/native-chat/queue/NativeChatWaitingAgentMailActions'

/** What the pane's transcript rows offer: rewind on prompts, fork on responses, the chat a
 *  "Forked from" divider opens, and Steer and Delete on other agents' waiting mail. */
export function NativeChatRowActionsProvider({
  pane,
  chat,
  forks,
  children
}: {
  pane: Pick<NativeChatStructuredViewProps, 'tabId' | 'sessionId' | 'agent' | 'target'>
  chat: {
    rewind: { surface: NativeChatRewindSurface | undefined }
    waitingAgentMail: NativeChatWaitingAgentMail
    waitingAgentRows: readonly NativeChatMessage[]
  }
  /** The session's fork, shared with its `/fork` and `/btw` commands. */
  forks: NativeChatPaneForks
  children: React.ReactNode
}): React.JSX.Element {
  const worktreeId = useNativeChatTabOwnerWorktreeId(pane.tabId)
  const { agent, target, sessionId } = pane
  // A refusal needs no notice: the row keeps waiting, and is read after the step either way.
  const sendNow = useCallback(
    (clientMessageId: string) =>
      callStructuredAgentSession(target, 'agentSession.sendNow', {
        sessionId,
        clientMessageId
      }).catch((error: unknown) => console.warn('[native-chat] Send now failed:', error)),
    [target, sessionId]
  )
  // An unreachable host cannot open the source, so its divider shows plain words until it returns.
  const sourceOpenable = useAppStoreWithHostStatuses(
    (state, statuses) =>
      worktreeId !== null && selectNativeChatForkSourceOpenable(state, statuses, worktreeId, target)
  )
  // A fork and its source share a workspace and host.
  const openSource = useMemo(
    () =>
      worktreeId && sourceOpenable
        ? (sourceSessionId: string) =>
            void openDesktopStructuredSession(
              {
                kind: 'history',
                structuredSession: { sessionId: sourceSessionId, workspaceId: worktreeId },
                agent
              },
              { target, retry: 'open' }
            )
        : undefined,
    [agent, target, worktreeId, sourceOpenable]
  )
  return (
    <NativeChatSendNowContext.Provider value={sendNow}>
      <NativeChatRewindContext.Provider value={chat.rewind.surface}>
        <NativeChatForkContext.Provider value={forks.fork}>
          <NativeChatSideChatForkPointContext.Provider value={forks.sideChat?.reportForkPoint}>
            <NativeChatForkedFromContext.Provider value={openSource}>
              <NativeChatWaitingAgentMailContext.Provider value={chat.waitingAgentMail}>
                <NativeChatWaitingAgentMailRowsContext.Provider value={chat.waitingAgentRows}>
                  {children}
                </NativeChatWaitingAgentMailRowsContext.Provider>
              </NativeChatWaitingAgentMailContext.Provider>
            </NativeChatForkedFromContext.Provider>
          </NativeChatSideChatForkPointContext.Provider>
        </NativeChatForkContext.Provider>
      </NativeChatRewindContext.Provider>
    </NativeChatSendNowContext.Provider>
  )
}
