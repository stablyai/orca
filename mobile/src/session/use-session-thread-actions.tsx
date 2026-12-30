import { useCallback, type ReactElement } from 'react'
import { THREAD_RECORDS_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/protocol/mobile-runtime-capabilities'
import { sessionTabPaneKey } from '../../../src/shared/remote-runtime/session-graph/session-tab-pane-key'
import { threadRowKey } from '../agents/agent-list-rows'
import { rowThread } from '../agents/threads/row-thread'
import { threadMenuActions } from '../agents/threads/thread-row-actions'
import { useThreadActions } from '../agents/threads/use-thread-actions'
import { useThreadWrites } from '../agents/threads/use-thread-writes'
import { markdownPreviewLine } from '../components/markdown/parsing/markdown-preview-line'
import type { ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import type { MobileSessionGroups } from './mobile-session-groups'
import { useLeaveWithThread, type LeaveWithThreadScope } from './use-leave-with-thread'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import {
  getMobileSessionTabTitle,
  resolveMobileTerminalTabAgentId
} from './tabs/mobile-terminal-tab-agent'
import { useListedTabAgent } from './tabs/use-cached-host-worktrees'
import { useMarkViewedAgentRead } from './tabs/use-mark-viewed-agent-read'

export type SessionThreadScope = Pick<MobileSessionGroups, 'route' | 'connection' | 'feedback'> &
  LeaveWithThreadScope

/** Snooze and Mark as done for the thread in the open tab: none for a worker, a bot's chat, a tab without
 *  an agent, or a computer that keeps no threads. */
export function useSessionThreadActions(
  scope: SessionThreadScope,
  tab: MobileSessionTab | null,
  menuOpen: boolean
): { rows: ActionSheetAction[]; sheets: ReactElement } {
  const t = useMobileTranslation()
  const { route, connection, feedback } = scope
  const { hostId, worktreeId } = route
  const executionHost = useWorkspaceExecutionHost()
  const { client, connState } = connection
  const { showToast } = feedback
  const keepsThreads = useRouteCapability(THREAD_RECORDS_RUNTIME_CAPABILITY)
  const hasAgent = tab?.type === 'agent-session' || (tab?.type === 'terminal' && !!tab.agentStatus)
  const { agent, readAgain } = useListedTabAgent({
    hostId,
    executionHost,
    client,
    connState,
    worktreeId,
    paneKey: keepsThreads && hasAgent ? sessionTabPaneKey(tab) : undefined,
    asked: menuOpen
  })
  const thread = agent?.thread
  // A thread that woke counts as seen once looked at, though nothing in it is unread.
  const woke =
    thread?.state === 'woke' && (tab?.type === 'terminal' || tab?.type === 'agent-session')
  useMarkViewedAgentRead(client, connState, woke ? { ...tab, unread: true } : null)
  // This route's client already goes to the computer that runs the workspace.
  const { pendingThreads, change } = useThreadWrites(client ? [{ hostId, client }] : [], readAgain)
  const leaving = useLeaveWithThread(scope, tab?.id, change)
  const { handlers, sheets } = useThreadActions(
    client ? [{ hostId, client }] : [],
    leaving.change,
    useCallback((message, action) => showToast({ message, action }), [showToast]),
    leaving.leave
  )
  if (!tab || !agent || !thread) {
    return { rows: [], sheets }
  }
  const changing = pendingThreads?.[threadRowKey(hostId, undefined, thread.id)]
  const subject = {
    address: { hostId, id: thread.id },
    // Its snooze is only undone here, never counted down.
    thread: rowThread(thread, undefined, 0, changing === 'deleted' ? undefined : changing),
    waiting: agent.state === 'waiting' || agent.state === 'blocked',
    // As the list names it; a thread with no name of its own goes by its tab.
    title: markdownPreviewLine(
      agent.conversationName?.trim() ||
        thread.title?.trim() ||
        getMobileSessionTabTitle(
          tab,
          t,
          tab.type === 'terminal' ? resolveMobileTerminalTabAgentId(tab) : null
        )
    )
  }
  return { rows: threadMenuActions(subject, handlers, t), sheets }
}
