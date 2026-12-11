import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { useMemo } from 'react'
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
import { NativeChatCodeRunTargetContext } from '@/components/native-chat/markdown/code/native-chat-code-run-target'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { useAppStore } from '@/store'
import { canOfferWorktreeFloatingPanel } from '@/components/worktree-floating-panel/worktree-floating-panel-availability'

/** What the pane's transcript rows offer: rewind on prompts, fork on responses, the chat a
 *  "Forked from" divider opens, Steer and Delete on other agents' waiting mail, and running a
 *  reply's shell blocks in the workspace's floating panel. */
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
  const { agent, target, tabId, sessionId } = pane
  const panelOffered = useAppStore(
    (state) => worktreeId !== null && canOfferWorktreeFloatingPanel(state, worktreeId)
  )
  const runTarget = useMemo(
    () =>
      worktreeId && panelOffered
        ? {
            worktreeId,
            draftScopeKey: structuredAgentSessionDraftScopeKey(sessionId),
            composerTabId: tabId
          }
        : null,
    [worktreeId, panelOffered, sessionId, tabId]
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
    <NativeChatRewindContext.Provider value={chat.rewind.surface}>
      <NativeChatForkContext.Provider value={forks.fork}>
        <NativeChatSideChatForkPointContext.Provider value={forks.sideChat?.reportForkPoint}>
          <NativeChatForkedFromContext.Provider value={openSource}>
            <NativeChatWaitingAgentMailContext.Provider value={chat.waitingAgentMail}>
              <NativeChatWaitingAgentMailRowsContext.Provider value={chat.waitingAgentRows}>
                <NativeChatCodeRunTargetContext.Provider value={runTarget}>
                  {children}
                </NativeChatCodeRunTargetContext.Provider>
              </NativeChatWaitingAgentMailRowsContext.Provider>
            </NativeChatWaitingAgentMailContext.Provider>
          </NativeChatForkedFromContext.Provider>
        </NativeChatSideChatForkPointContext.Provider>
      </NativeChatForkContext.Provider>
    </NativeChatRewindContext.Provider>
  )
}
