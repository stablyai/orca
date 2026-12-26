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
import { useAppStore } from '@/store'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'
import { isTuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { NativeChatForkWindowHost } from './fork-window/NativeChatForkWindow'
import { nativeChatWorktreeForkSourceBranch } from './native-chat-worktree-fork'
import { useNativeChatWorktreeForkRequest } from './native-chat-worktree-fork-requests'

/** The chat tab's title, as a subagent addresses its report. */
function chatTabLabel(tabId: string, worktreeId: string): string | undefined {
  const tab = useAppStore
    .getState()
    .unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
  return tab ? tab.customLabel || tab.label || undefined : undefined
}

/** The workspace showing a chat's tab; a fork into a new worktree lives apart from its source. */
function openChatWorkspaceId(sessionId: string, fallback: string): string {
  const tabs = ownWorkspaceValues(useAppStore.getState().unifiedTabsByWorktree).flat()
  return (
    tabs.find((tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId)
      ?.worktreeId ?? fallback
  )
}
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
  messages,
  hasOlder,
  usageLimited,
  children
}: {
  pane: Pick<NativeChatStructuredViewProps, 'tabId' | 'agent' | 'target' | 'sessionId'>
  chat: {
    rewind: { surface: NativeChatRewindSurface | undefined }
    waitingAgentMail: NativeChatWaitingAgentMail
    waitingAgentRows: readonly NativeChatMessage[]
  }
  /** The session's fork, shared with its `/fork` and `/btw` commands. */
  forks: NativeChatPaneForks
  /** The transcript a Fork window cuts from. */
  messages: readonly NativeChatMessage[]
  /** The chat has older messages than `messages` holds. */
  hasOlder: boolean
  /** Every Fork window, however it opens, suggests another agent at a usage limit. */
  usageLimited: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const worktreeId = useNativeChatTabOwnerWorktreeId(pane.tabId)
  const { agent, target } = pane
  const subagentOffered =
    forks.fork !== undefined &&
    forks.fork.support.kind !== 'none' &&
    forks.fork.subagentOffered !== false
  useNativeChatWorktreeForkRequest(pane.tabId, forks.fork?.openWorktreeForkLatest, subagentOffered)
  // An unreachable host cannot open the source, so its divider shows plain words until it returns.
  const sourceOpenable = useAppStoreWithHostStatuses(
    (state, statuses) =>
      worktreeId !== null && selectNativeChatForkSourceOpenable(state, statuses, worktreeId, target)
  )
  // A fork and its source share a host; a fork into a new worktree has its source open elsewhere.
  const openSource = useMemo(
    () =>
      worktreeId && sourceOpenable
        ? (sourceSessionId: string) =>
            void openDesktopStructuredSession(
              {
                kind: 'history',
                structuredSession: {
                  sessionId: sourceSessionId,
                  workspaceId: openChatWorkspaceId(sourceSessionId, worktreeId)
                },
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
                {children}
              </NativeChatWaitingAgentMailRowsContext.Provider>
            </NativeChatWaitingAgentMailContext.Provider>
            {forks.fork?.worktreeForkDialog && worktreeId && isTuiAgent(agent) ? (
              <NativeChatForkWindowHost
                dialog={forks.fork.worktreeForkDialog}
                source={{
                  kind: 'structured',
                  agent,
                  sessionId: pane.sessionId,
                  // An agent that can't copy its chat still forks, with a recap only.
                  cutsHere: forks.fork.support.kind !== 'none',
                  worktreeId,
                  target,
                  label: chatTabLabel(pane.tabId, worktreeId) ?? agent,
                  usageLimited,
                  subagentOffered,
                  newWorktreeOffered:
                    forks.fork.worktreeForkOffered === true &&
                    nativeChatWorktreeForkSourceBranch(worktreeId) !== null,
                  destinationOffered:
                    forks.fork.support.kind !== 'none' && forks.fork.worktreeForkOffered === true,
                  messages: () => messages,
                  earlierUnloaded: hasOlder,
                  cutThrough: (throughItemId) => throughItemId,
                  request: forks.fork.request
                }}
              />
            ) : null}
          </NativeChatForkedFromContext.Provider>
        </NativeChatSideChatForkPointContext.Provider>
      </NativeChatForkContext.Provider>
    </NativeChatRewindContext.Provider>
  )
}
