import type React from 'react'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { isStructuredTab } from '#shared/agent-session/view/structured-agent-session-tab'
import type { AgentStatusEntry, AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import { isBuiltInAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import type { ConversationReferenceCreate } from '#shared/conversation-reference'
import {
  getConnectionExecutionHostId,
  getWorktreeExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { Worktree } from '#shared/worktree/types'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { structuredChatTabById } from './agent-session/tab-identity/structured-chat-tab-index'
import { writeConversationReferenceDrag } from './conversation-reference-drag'
import { resolveOwnerOrLocal } from './workspace/ownership/worktree-runtime-owner'

type SidebarThreadReferenceSubject = {
  paneKey: string
  tabPaneKey?: string
  paneTitle: string
  plainTerminal?: true
  rowSource?: 'live' | 'subagent'
  agentType: AgentType
  worktree: Worktree
  repo: Repo | null
  tab: { id: string; worktreeId: string }
  currentAgentEntry: AgentStatusEntry | null
  paneEntry?: AgentStatusEntry
  latestEvent: { entry: AgentStatusEntry } | null
  saved?: {
    host: ExecutionHostId
    workspace: string
    title: string
    chat: string | null
    provider: string | null
  }
}

function isSubagentThread(thread: SidebarThreadReferenceSubject): boolean {
  const pane = thread.tabPaneKey ?? thread.paneKey
  return thread.rowSource === 'subagent' || pane.includes('\u0000subagent:')
}

function threadEntry(thread: SidebarThreadReferenceSubject): AgentStatusEntry | undefined {
  return thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry
}

function resolveThreadTitle(
  thread: SidebarThreadReferenceSubject,
  entry: AgentStatusEntry | undefined,
  title?: string
): string {
  const rawTitle =
    title?.trim() ||
    thread.paneTitle.trim() ||
    thread.saved?.title.trim() ||
    (entry ? getAgentRowPrimaryText(entry) : '') ||
    thread.agentType
  return sliceAtCodeUnitLimit(rawTitle, 1024)
}

function findLiveStructuredTab(
  state: AppState,
  workspaceId: string,
  tabId: string,
  chatSessionId: string | null
) {
  const byId = structuredChatTabById(state.unifiedTabsByWorktree, workspaceId, tabId)
  if (byId) {
    return byId
  }
  if (!chatSessionId) {
    return undefined
  }
  return state.unifiedTabsByWorktree[workspaceId]?.find(
    (candidate) => isStructuredTab(candidate) && candidate.entityId === chatSessionId
  )
}

function resolveTranscriptExecutionHostId(
  state: AppState,
  thread: SidebarThreadReferenceSubject,
  entry: AgentStatusEntry | undefined,
  workspaceId: string
): ExecutionHostId | null {
  if (thread.saved?.host) {
    return thread.saved.host
  }
  const match = resolveOwnerOrLocal(state, { workspaceId })
  if (match.kind !== 'resolved') {
    return null
  }
  if (match.owner.endpoint.kind === 'environment') {
    return toRuntimeExecutionHostId(match.owner.endpoint.environmentId)
  }
  if (entry?.connectionId) {
    return getConnectionExecutionHostId(entry.connectionId)
  }
  return getWorktreeExecutionHostId(thread.worktree, thread.repo ?? undefined)
}

export function canReferenceSidebarThread(thread: SidebarThreadReferenceSubject): boolean {
  return sidebarThreadConversationReference(thread) !== null
}

/** Resolves an open or saved sidebar thread into a conversation reference source. */
export function sidebarThreadConversationReference(
  thread: SidebarThreadReferenceSubject,
  title?: string
): ConversationReferenceCreate | null {
  if (thread.plainTerminal || isSubagentThread(thread)) {
    return null
  }
  const entry = threadEntry(thread)
  const workspaceId = thread.saved?.workspace ?? thread.tab.worktreeId ?? thread.worktree.id
  const pane = thread.tabPaneKey ?? thread.paneKey
  const chatSessionId = thread.saved?.chat ?? chatPaneKeySessionId(pane)
  const label = resolveThreadTitle(thread, entry, title)
  const state = useAppStore.getState()
  const liveTab = findLiveStructuredTab(state, workspaceId, thread.tab.id, chatSessionId)
  if (liveTab) {
    const owner = structuredAgentSessionOwnerForTab(state, liveTab)
    return owner
      ? {
          source: {
            kind: 'structured',
            sessionId: liveTab.entityId,
            workspaceId: liveTab.worktreeId
          },
          title: label,
          executionHostId: owner
        }
      : null
  }
  if (chatSessionId) {
    let executionHostId: ExecutionHostId | null = thread.saved?.host ?? null
    if (!executionHostId) {
      const match = resolveOwnerOrLocal(state, { workspaceId })
      if (match.kind !== 'resolved') {
        return null
      }
      executionHostId =
        match.owner.endpoint.kind === 'environment'
          ? toRuntimeExecutionHostId(match.owner.endpoint.environmentId)
          : getWorktreeExecutionHostId(thread.worktree, thread.repo ?? undefined)
    }
    return {
      source: { kind: 'structured', sessionId: chatSessionId, workspaceId },
      title: label,
      executionHostId
    }
  }
  const providerId = entry?.providerSession?.id ?? thread.saved?.provider ?? null
  if (!providerId || !isBuiltInAiVaultAgent(thread.agentType)) {
    return null
  }
  const executionHostId = resolveTranscriptExecutionHostId(state, thread, entry, workspaceId)
  if (!executionHostId) {
    return null
  }
  return {
    source: { kind: 'transcript', agent: thread.agentType, sessionId: providerId },
    title: label,
    executionHostId
  }
}

/** A sidebar thread row dragged into a chat message box references its conversation; refused otherwise. */
export function startSidebarThreadReferenceDrag(
  event: React.DragEvent<HTMLElement>,
  thread: SidebarThreadReferenceSubject,
  title?: string
): void {
  event.stopPropagation()
  if (
    event.target instanceof Element &&
    event.target.closest('[data-activity-thread-control]') !== null
  ) {
    event.preventDefault()
    return
  }
  const reference = sidebarThreadConversationReference(thread, title)
  if (!reference) {
    event.preventDefault()
    return
  }
  writeConversationReferenceDrag(event.dataTransfer, reference)
}
