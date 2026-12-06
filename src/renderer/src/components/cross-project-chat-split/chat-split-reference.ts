import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { recordedWorkspaceOwner } from '@/lib/workspace/ownership/recorded-workspace-owner'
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

export function chatSplitTabOwner(
  state: WorktreeRuntimeOwnerState,
  tab: Tab
): ExecutionHostId | null {
  return tab.contentType === 'terminal'
    ? (tab.executionHostId ?? recordedWorkspaceOwner(state, tab.worktreeId))
    : structuredAgentSessionOwnerForTab(state, tab)
}

export function createChatSplitTabMembership(state: ChatSplitTabState, worktreeId: string) {
  const groups = Object.hasOwn(state.groupsByWorktree, worktreeId)
    ? (state.groupsByWorktree[worktreeId] ?? [])
    : []
  const terminals =
    state.tabsByWorktree && Object.hasOwn(state.tabsByWorktree, worktreeId)
      ? (state.tabsByWorktree[worktreeId] ?? [])
      : []
  return {
    groupTabs: new Map(groups.map((group) => [group.id, new Set(group.tabOrder)])),
    terminalIds: new Set(terminals.map((tab) => tab.id))
  }
}

export function isEligibleChatSplitTab(
  tab: Tab,
  executionHostId: ExecutionHostId,
  membership: ReturnType<typeof createChatSplitTabMembership>
): tab is ChatSplitTab {
  return Boolean(
    membership.groupTabs.get(tab.groupId)?.has(tab.id) &&
    ((isStructuredTab(tab) &&
      tab.agentSessionAgent &&
      structuredAgentSessionTargetForHost(executionHostId)) ||
      (tab.contentType === 'terminal' && membership.terminalIds.has(tab.entityId)))
  )
}

export function resolveChatSplitTab(
  state: ChatSplitTabState,
  reference: ChatSplitReference
): ChatSplitTab | null {
  if (!Object.hasOwn(state.unifiedTabsByWorktree, reference.worktreeId)) {
    return null
  }
  const membership = createChatSplitTabMembership(state, reference.worktreeId)
  return (
    state.unifiedTabsByWorktree[reference.worktreeId]?.find(
      (candidate): candidate is ChatSplitTab =>
        candidate.id === reference.tabId &&
        candidate.entityId === reference.sessionId &&
        candidate.worktreeId === reference.worktreeId &&
        chatSplitTabOwner(state, candidate) === reference.executionHostId &&
        isEligibleChatSplitTab(candidate, reference.executionHostId, membership)
    ) ?? null
  )
}
