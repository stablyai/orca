import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  hasStructuredAgentSessionLaunchCancellationTombstone,
  shouldRetainStructuredAgentSessionLaunchTab
} from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import {
  executionHostIdForStructuredTarget,
  structuredAgentSessionTargetForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { readStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { isTabClosePending } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { AppState } from '../../types'
import type { RecentlyClosedTabPosition } from './recently-closed-tab-position'

/** Names a saved conversation on its host; reopening shows that chat again and never starts a new one. */
export type ClosedChatTabSnapshot = {
  sessionId: string
  executionHostId: ExecutionHostId
  title: string
  closedAt: number
  agent?: AgentType
  color?: string
  position?: RecentlyClosedTabPosition
}

const NOTHING_TO_RECORD = (): void => {}

/** Reads the chat as its close is asked for; the returned call records it once its tab is gone. */
export function closedChatRecording(
  get: () => AppState,
  tab: Tab,
  closedByUser: boolean
): () => void {
  if (!closedByUser || tab.contentType !== 'agent-session') {
    return NOTHING_TO_RECORD
  }
  const { entityId: sessionId, worktreeId } = tab
  const target = structuredAgentSessionTargetForTab(get(), tab)
  // A chat whose launch this close cancels has nothing to come back to.
  if (
    !target ||
    shouldRetainStructuredAgentSessionLaunchTab(worktreeId, sessionId) ||
    hasStructuredAgentSessionLaunchCancellationTombstone(worktreeId, sessionId)
  ) {
    return NOTHING_TO_RECORD
  }
  const position = positionOncePendingClosesLand(get(), tab)
  const chat: ClosedChatTabSnapshot = {
    sessionId,
    executionHostId: executionHostIdForStructuredTarget(target),
    title: readStructuredChatTabName(tab, get()),
    closedAt: Date.now(),
    ...(tab.agentSessionAgent ? { agent: tab.agentSessionAgent } : {}),
    ...(tab.color ? { color: tab.color } : {}),
    ...(position ? { position } : {})
  }
  return () => get().recordClosedChatTab(worktreeId, chat)
}

/** A bulk close asks for every tab before main drops the first; place each as if the earlier ones had gone. */
function positionOncePendingClosesLand(
  state: Pick<AppState, 'groupsByWorktree'>,
  tab: Tab
): RecentlyClosedTabPosition | undefined {
  const group = state.groupsByWorktree[tab.worktreeId]?.find((entry) => entry.id === tab.groupId)
  const groupIndex = group?.tabOrder.filter((id) => !isTabClosePending(id)).indexOf(tab.id) ?? -1
  return group && groupIndex >= 0
    ? { groupId: group.id, groupIndex, ...(tab.isPinned ? { isPinned: true } : {}) }
    : undefined
}
