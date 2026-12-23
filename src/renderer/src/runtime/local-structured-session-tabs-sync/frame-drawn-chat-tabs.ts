// Main places/removes listed chats and frames draw their tabs; listing changes only labels in framed workspaces.

import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { defaultAgentChatLabel } from '../../../../shared/agent-session/conversation-naming/agent-session-chat-label'

import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { syncHostDrawnChatLabelsInWindowLayoutCopy } from '../../lib/workspace/persistence/main-owned-session-saves'
import { runWithUnifiedTabBaselineUpdate } from '../../lib/workspace/persistence/window-layout-copy-state'
import { windowAcknowledgedSessionEntries } from '../../lib/workspace/persistence/workspace-session-acknowledged-entries'
import { useAppStore } from '../../store'

export type DrawnChatLabel = { worktreeId: string; tabId: string; label: string }

/** Apply host-computed chat labels and mirror them into persistence baselines so startup reconciliation does not echo them back. */
export function applyHostDrawnChatLabels(labels: readonly DrawnChatLabel[]): void {
  if (labels.length === 0) {
    return
  }
  runWithUnifiedTabBaselineUpdate(() => {
    useAppStore.getState().setTabLabels(labels)
  })
  windowAcknowledgedSessionEntries.acknowledgeDrawnChatLabels(LOCAL_EXECUTION_HOST_ID, labels)
  syncHostDrawnChatLabelsInWindowLayoutCopy(LOCAL_EXECUTION_HOST_ID, labels)
}

/** The host's chat titles that differ from the labels on the window's drawn chat tabs. */
export function drawnChatLabelChanges(
  drawnTabs: readonly Tab[],
  snapshot: RuntimeMobileSessionTabsResult
): DrawnChatLabel[] {
  if (drawnTabs.length === 0) {
    return []
  }
  const drawnBySessionId = new Map<string, Tab>()
  for (const tab of drawnTabs) {
    if (tab.contentType === 'agent-session' && !drawnBySessionId.has(tab.entityId)) {
      drawnBySessionId.set(tab.entityId, tab)
    }
  }
  if (drawnBySessionId.size === 0) {
    return []
  }
  const changes: DrawnChatLabel[] = []
  for (const listed of snapshot.tabs) {
    if (listed.type !== 'agent-session') {
      continue
    }
    const drawn = drawnBySessionId.get(listed.sessionId)
    // Same rule as the mirror's label, so a drawn tab reads as an undrawn one would.
    const label = listed.title?.trim() || defaultAgentChatLabel(listed.agent)
    if (drawn && drawn.label !== label) {
      changes.push({ worktreeId: snapshot.worktree, tabId: drawn.id, label })
    }
  }
  return changes
}

export function emitDrawnChatLabelChanges(
  drawnTabs: readonly Tab[] | undefined,
  snapshot: RuntimeMobileSessionTabsResult,
  onDrawnChatLabel?: (change: DrawnChatLabel) => void
): void {
  if (!onDrawnChatLabel || !drawnTabs || drawnTabs.length === 0) {
    return
  }
  for (const change of drawnChatLabelChanges(drawnTabs, snapshot)) {
    onDrawnChatLabel(change)
  }
}
