import {
  chatPaneAddressTabId,
  chatPaneKey
} from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { forgetDirectlyOpenedChat } from '@/runtime/web-session-tabs-sync/tracking/directly-opened-chat-tabs'
import { retireNativeChatDraftPosition } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { retireNativeChatSubagentViews } from '@/lib/agent-session/navigation/native-chat-open-subagent'
import { releaseRemovedChatTabsLater } from './native-chat-removed-tab-releaser'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { structuredAgentSessionTargetForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { disposeStructuredSessionSelection } from '@/lib/agent-session/options/structured-agent-session-selection-controller'
import { disposeOrchestrationSessionWorkers } from '@/lib/orchestration-session-workers'
import { releaseRecordedStructuredAgentSessionSends } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
// upward-import-ok: the session's a2ui state lives with the surfaces' host; retirement releases it when the last view closes.
import { releaseA2uiSession } from '@/components/native-chat/media/a2ui/native-chat-a2ui-processor-registry'
import { chatTabsShowingConversation } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { releaseUnusedStructuredReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-registry'

type TabsByWorktree = Record<string, Tab[]>

/** Retires the tab's draft position and closes the sheet on loss of the last view. */
export function retireNativeChatTab(
  tab: Tab,
  nextTabsByWorktree: TabsByWorktree,
  /** Resolves an unstamped legacy tab's host the way its view registered it. */
  ownerState: WorktreeRuntimeOwnerState
): void {
  const host = parseExecutionHostId(tab.executionHostId)
  if (host?.kind === 'runtime') {
    forgetDirectlyOpenedChat(host.environmentId, tab.worktreeId, tab.entityId, tab.id)
  }
  retireNativeChatDraftPosition(
    readNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(tab.entityId)),
    tab.id
  )
  const showing = [...chatTabsShowingConversation(nextTabsByWorktree, chatPaneKey(tab.entityId))]
  if (showing.length === 0) {
    retireNativeChatSubagentViews(chatPaneAddressTabId(tab.entityId))
    releaseRecordedStructuredAgentSessionSends(tab.entityId)
    releaseA2uiSession(tab.entityId)
  }
  // Host-keyed registrations end once no tab shows the chat on this host, a tab re-stamped to another host included.
  const target = structuredAgentSessionTargetForTab(ownerState, tab)
  const targetHost = hostKey(target)
  if (
    showing.some(
      (other) => hostKey(structuredAgentSessionTargetForTab(ownerState, other)) === targetHost
    )
  ) {
    return
  }
  // A never-shown chat's owner has no holder to release it; a held one releases itself on unmount.
  releaseUnusedStructuredReadOwner(tab.entityId, target, tab.executionHostId ?? '')
  if (target) {
    // Render-time registrations of a chat that may never have been shown, so no effect cleanup frees them.
    if (tab.agentSessionAgent) {
      disposeStructuredSessionSelection(target, tab.entityId, tab.agentSessionAgent)
    }
    disposeOrchestrationSessionWorkers(target, tab.entityId)
  }
}

function hostKey(target: RuntimeClientTarget | null): string | null {
  return target ? (target.kind === 'local' ? 'local' : target.environmentId) : null
}

export function retireRemovedNativeChatTabs(
  previousTabsByWorktree: TabsByWorktree,
  nextTabsByWorktree: TabsByWorktree,
  worktreeId: string,
  ownerState: WorktreeRuntimeOwnerState
): void {
  const before = previousTabsByWorktree[worktreeId]
  const after = nextTabsByWorktree[worktreeId]
  if (before === after || !before?.length) {
    return
  }
  const remaining = new Map((after ?? []).map((tab) => [tab.id, tab]))
  const removed: Tab[] = []
  for (const tab of before) {
    const next = remaining.get(tab.id)
    if (
      tab.contentType === 'agent-session' &&
      (next?.contentType !== tab.contentType ||
        next.entityId !== tab.entityId ||
        next.executionHostId !== tab.executionHostId)
    ) {
      retireNativeChatTab(tab, nextTabsByWorktree, ownerState)
      if (!next) {
        removed.push(tab)
      }
    }
  }
  releaseRemovedChatTabsLater(removed)
}
