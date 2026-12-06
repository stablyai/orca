import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { isStructuredTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import type { StructuredAgentSessionTab } from '../native-chat/pane/routing/native-chat-surface-slots'
import type { ChatSplitReference } from './chat-split-snapshot'
export {
  chatSplitReferenceSchema,
  parseChatSplitState,
  sameChatSplitReference
} from './chat-split-snapshot'
export type { ChatSplitReference, ChatSplitSnapshot } from './chat-split-snapshot'

export type ChatSplitTabState = WorktreeRuntimeOwnerState & {
  unifiedTabsByWorktree: Record<string, readonly Tab[]>
  groupsByWorktree: Record<string, readonly TabGroup[]>
  tabsByWorktree?: Record<string, readonly { id: string }[]>
}

type ChatSplitTab = StructuredAgentSessionTab | (Tab & { contentType: 'terminal' })

export function resolveChatSplitTab(
  state: ChatSplitTabState,
  reference: ChatSplitReference
): ChatSplitTab | null {
  const tab = state.unifiedTabsByWorktree[reference.worktreeId]?.find(
    (candidate): candidate is ChatSplitTab =>
      candidate.id === reference.tabId &&
      candidate.entityId === reference.sessionId &&
      candidate.worktreeId === reference.worktreeId &&
      ((isStructuredTab(candidate) &&
        Boolean(candidate.agentSessionAgent) &&
        Boolean(structuredAgentSessionTargetForHost(reference.executionHostId))) ||
        (candidate.contentType === 'terminal' &&
          Boolean(
            state.tabsByWorktree?.[reference.worktreeId]?.some(
              (tab) => tab.id === candidate.entityId
            )
          ))) &&
      structuredAgentSessionOwnerForTab(state, candidate) === reference.executionHostId
  )
  return tab &&
    state.groupsByWorktree[reference.worktreeId]?.some(
      (group) => group.id === tab.groupId && group.tabOrder.includes(tab.id)
    )
    ? tab
    : null
}
