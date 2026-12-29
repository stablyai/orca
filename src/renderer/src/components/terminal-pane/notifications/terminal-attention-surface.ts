/** Binds provider-neutral attention policy to terminal state; owns PTY/leaf/layout admission checks. */
import type { useAppStore } from '@/store/index'
import type {
  AgentAttentionSubject,
  AgentAttentionSurface,
  AgentAttentionSurfaceAdmission,
  AgentAttentionSurfaceSubject,
  AgentAttentionLiveness
} from '@/attention/agent-attention-contract'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  getPaneKeyTabId,
  hasLivePtyForNotification,
  isCurrentKnownPaneKey,
  isCurrentLivePaneKey
} from './terminal-notification-liveness'
import {
  isActiveWorkspaceUncovered,
  isTabOnScreen,
  isWorkspaceOnScreen
} from '@/attention/agent-auto-ack-targets'
import { isWorkspaceNotificationMutedBySidebarFilters } from '@/attention/hidden-workspace-notification-mute'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'

type StoreSnapshot = ReturnType<typeof useAppStore.getState>

function admitTerminalPane(
  state: StoreSnapshot,
  subject: AgentAttentionSurfaceSubject,
  liveness: AgentAttentionLiveness
): AgentAttentionSurfaceAdmission {
  const tabId = getPaneKeyTabId(subject.surfaceKey)
  if (tabId === null) {
    return { admitted: false, cause: 'unknown-surface' }
  }
  // Late completion from a closed split must not notify just because a sibling pane remains live.
  const isCurrentPane = liveness.hasLiveSession
    ? isCurrentLivePaneKey(state, subject.workspaceId, subject.surfaceKey)
    : isCurrentKnownPaneKey(state, subject.workspaceId, subject.surfaceKey)
  return isCurrentPane
    ? { admitted: true, groupId: tabId }
    : { admitted: false, cause: 'superseded-surface' }
}

function resolveViewedPaneKey(state: StoreSnapshot, tabId: string): string | null {
  const leafId = state.terminalLayoutsByTabId[tabId]?.activeLeafId ?? null
  return leafId !== null && isTerminalLeafId(leafId) ? makePaneKey(tabId, leafId) : null
}

// Why the whole tab: every split pane of the tab on screen is read, so none earns a marker.
function isViewedTerminalPane(state: StoreSnapshot, workspaceId: string, paneKey: string): boolean {
  const tabId = getPaneKeyTabId(paneKey)
  return tabId !== null && isTabOnScreen(state, workspaceId, tabId, 'terminal')
}

export function createTerminalAttentionSurface(
  state: StoreSnapshot,
  options?: { ownerWindowClosed?: boolean; finishedTurnAt?: number }
): AgentAttentionSurface {
  const ownerWindowClosed = options?.ownerWindowClosed === true
  const finishedTurnAt = options?.finishedTurnAt ?? Infinity
  return {
    // Shutdown clears PTY IDs before async kills; checking liveness here rejects every late timer/closure source.
    hasLiveSession: (subject: AgentAttentionSubject) =>
      ownerWindowClosed
        ? Boolean(subject.surfaceKey && state.agentStatusByPaneKey.has(subject.surfaceKey))
        : hasLivePtyForNotification(state, subject.workspaceId, subject.surfaceKey),
    admitSurface: (subject, liveness) => {
      if (ownerWindowClosed) {
        // Delegated closed-main workspaces hold no local tabs here; main already verified the hook.
        const tabId = getPaneKeyTabId(subject.surfaceKey)
        return tabId !== null
          ? { admitted: true, groupId: tabId }
          : { admitted: false, cause: 'unknown-surface' }
      }
      const admission = admitTerminalPane(state, subject, liveness)
      // A finish waits out a quiet window; another device may have read this turn meanwhile.
      return admission.admitted &&
        liveness.hasFreshActivityEvidence &&
        (state.acknowledgedAgentsByPaneKey[subject.surfaceKey] ?? 0) >= finishedTurnAt &&
        !isViewedTerminalPane(state, subject.workspaceId, subject.surfaceKey)
        ? { admitted: false, cause: 'viewed' }
        : admission
    },
    isSurfaceViewed: (subject) =>
      !ownerWindowClosed && isViewedTerminalPane(state, subject.workspaceId, subject.surfaceKey),
    // Why: in-app selection alone is not viewing — a backgrounded Orca, Settings or an away user still need unread.
    isWorkspaceViewed: (workspaceId) =>
      !ownerWindowClosed && isWorkspaceOnScreen(state, workspaceId),
    isWorkspaceActive: (workspaceId) =>
      !ownerWindowClosed && isActiveWorkspaceUncovered(state, workspaceId),
    isWorkspaceMuted: (workspaceId) =>
      isWorkspaceNotificationMutedBySidebarFilters(state, readRuntimeStatuses(), workspaceId),
    resolveViewedSubjectKey: (groupId) => resolveViewedPaneKey(state, groupId)
  }
}
