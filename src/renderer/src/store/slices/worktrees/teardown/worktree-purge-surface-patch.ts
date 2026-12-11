import type { AppState } from '../../../types'
import { forgetRemoteMuteGenerations } from '../../browser/audio/browser-audio-actions'
import type { createWorktreePurgeOmitters } from './worktree-purge-omitters'

type WorktreePurgeOmitters = ReturnType<typeof createWorktreePurgeOmitters>

/** The paneKey-keyed sleeping maps after the caller's own omission policy. */
export type WorktreePurgeSleepingMaps = Pick<
  AppState,
  'sleepingAgentSessionsByPaneKey' | 'agentLaunchConfigByPaneKey'
>

/** Tab-, PTY-, pane-, page- and file-keyed state of purged surfaces; never a worktree-keyed bucket. */
export function buildWorktreePurgeSurfacePatch(
  s: AppState,
  omitters: WorktreePurgeOmitters,
  sleeping: WorktreePurgeSleepingMaps,
  changedPaneKeys?: Set<string>
): Partial<AppState> {
  const {
    omitByTabId,
    omitByPtyId,
    isDoomedPaneKey,
    omitByPaneKey,
    omitReadMarksByPaneKey,
    omitByBrowserWorkspaceId,
    omitByPageId,
    omitByFileId
  } = omitters
  const removedStatusKeys = new Set<string>()
  for (const key of s.agentStatusByPaneKey.keys()) {
    if (isDoomedPaneKey(key)) {
      removedStatusKeys.add(key)
      changedPaneKeys?.add(key)
    }
  }
  const nextAgentStatusByPaneKey = s.agentStatusByPaneKey.replace(
    Array.from(removedStatusKeys, (key) => [key, null] as const)
  )
  return {
    localOnlyScrollbackByTabId: omitByTabId(s.localOnlyScrollbackByTabId),
    runtimePaneTitlesByTabId: omitByTabId(s.runtimePaneTitlesByTabId),
    runtimePaneTitleAuthoritativeRevisionByTabId: omitByTabId(
      s.runtimePaneTitleAuthoritativeRevisionByTabId
    ),
    automaticAgentResumeClaimsByTabId: omitByTabId(s.automaticAgentResumeClaimsByTabId),
    nativeChatLaunchPromptByTabId: omitByTabId(s.nativeChatLaunchPromptByTabId),
    nativeChatLaunchDraftByTabId: omitByTabId(s.nativeChatLaunchDraftByTabId),
    // Why: bulk/hydration purge runs no terminal teardown, so it must drop the per-tab pane-expand flags itself.
    expandedPaneByTabId: omitByTabId(s.expandedPaneByTabId),
    canExpandPaneByTabId: omitByTabId(s.canExpandPaneByTabId),
    // Bulk/reconcile/project/hydration purges skip single-removal teardown and must evict terminal caches here.
    lastKnownRelayPtyIdByTabId: omitByTabId(s.lastKnownRelayPtyIdByTabId),
    // Reconnect maps prove orphan-sweep liveness; clear them or recreated IDs inherit phantom sessions.
    pendingReconnectPtyIdByTabId: omitByTabId(s.pendingReconnectPtyIdByTabId),
    unverifiedPtyLossTabIds: omitByTabId(s.unverifiedPtyLossTabIds),
    deferredSshSessionIdsByTabId: omitByTabId(s.deferredSshSessionIdsByTabId),
    pendingInitialCwdByTabId: omitByTabId(s.pendingInitialCwdByTabId),
    pendingIssueCommandSplitByTabId: omitByTabId(s.pendingIssueCommandSplitByTabId),
    pendingStartupByTabId: omitByTabId(s.pendingStartupByTabId),
    codexRestartNoticeByPtyId: omitByPtyId(s.codexRestartNoticeByPtyId),
    migrationUnsupportedByPtyId: omitByPtyId(s.migrationUnsupportedByPtyId),
    suppressedPtyExitIds: omitByPtyId(s.suppressedPtyExitIds),
    pendingPaneAccountRestarts: omitByPtyId(s.pendingPaneAccountRestarts),
    pendingSnapshotByPtyId: omitByPtyId(s.pendingSnapshotByPtyId),
    pendingColdRestoreByPtyId: omitByPtyId(s.pendingColdRestoreByPtyId),
    cacheTimerByKey: omitByPaneKey(s.cacheTimerByKey),
    // Bulk purges skip pane teardown, so evict its agent identity and activity state here.
    agentStatusByPaneKey: nextAgentStatusByPaneKey,
    agentConversationsByPaneKey: omitByPaneKey(s.agentConversationsByPaneKey),
    ...(nextAgentStatusByPaneKey !== s.agentStatusByPaneKey
      ? { agentStatusEpoch: s.agentStatusEpoch + 1 }
      : {}),
    agentLaunchConfigByPaneKey: sleeping.agentLaunchConfigByPaneKey,
    acknowledgedAgentsByPaneKey: omitReadMarksByPaneKey('acknowledgedAgentsByPaneKey'),
    activityClearedAtByPaneKey: omitReadMarksByPaneKey('activityClearedAtByPaneKey'),
    manuallyUnreadTurnsByPaneKey: omitReadMarksByPaneKey('manuallyUnreadTurnsByPaneKey'),
    paneForegroundAgentByPaneKey: omitByPaneKey(s.paneForegroundAgentByPaneKey),
    sleepingAgentSessionsByPaneKey: sleeping.sleepingAgentSessionsByPaneKey,
    structuredChatSleptAtByPaneKey: omitByPaneKey(s.structuredChatSleptAtByPaneKey),
    unreadTerminalTabs: omitByTabId(s.unreadTerminalTabs),
    unreadAgentCompletionPanes: omitByPaneKey(s.unreadAgentCompletionPanes),
    lastTerminalInputAtByPaneKey: omitByPaneKey(s.lastTerminalInputAtByPaneKey),
    browserPagesByWorkspace: (() => {
      const nextPages = omitByBrowserWorkspaceId(s.browserPagesByWorkspace)
      if (nextPages !== s.browserPagesByWorkspace) {
        const removedTabIds: string[] = []
        for (const tabId of Object.keys(s.browserPagesByWorkspace)) {
          if (!(tabId in nextPages)) {
            removedTabIds.push(tabId)
          }
        }
        forgetRemoteMuteGenerations(removedTabIds)
      }
      return nextPages
    })(),
    browserAnnotationsByPageId: omitByPageId(s.browserAnnotationsByPageId),
    browserAnnotationMarkerIdsByPageId: omitByPageId(s.browserAnnotationMarkerIdsByPageId),
    browserAudiblePageIds: omitByPageId(s.browserAudiblePageIds),
    browserCertificateFailuresByPageId: omitByPageId(s.browserCertificateFailuresByPageId),
    browserAudioMutedTabIds: omitByBrowserWorkspaceId(s.browserAudioMutedTabIds),
    remoteBrowserPageHandlesByPageId: omitters.omitBrowserPageHandles(),
    pendingAddressBarFocusByPageId: omitByPageId(s.pendingAddressBarFocusByPageId),
    // createBrowserTab writes both the workspace id and the page id into this map.
    pendingAddressBarFocusByTabId: omitByPageId(
      omitByBrowserWorkspaceId(s.pendingAddressBarFocusByTabId)
    ),
    recentlyClosedBrowserPagesByWorkspace: omitByBrowserWorkspaceId(
      s.recentlyClosedBrowserPagesByWorkspace
    ),
    editorDrafts: omitByFileId(s.editorDrafts),
    markdownViewMode: omitByFileId(s.markdownViewMode),
    markdownRichModeSizeOverride: omitByFileId(s.markdownRichModeSizeOverride),
    markdownFrontmatterVisible: omitByFileId(s.markdownFrontmatterVisible),
    editorCursorLine: omitByFileId(s.editorCursorLine),
    editorViewMode: omitByFileId(s.editorViewMode)
  }
}
