import { mirrorBrowserAgentPageActive } from '@/lib/browser/agent-activity/browser-agent-activity-state'
import { getBrowserPageRemoteOwnerEnvironmentId } from '../../browser/ownership/remote-browser-tab-ownership'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { buildMirroredAgentStatusPatch } from '../agent-status/agent-status-patch'
import {
  buildRemirroredClosedTabMarkerLiftPatch,
  buildRetractedMirroredTabSweepPatch
} from '../agent-status/agent-status-primitives'
import { collectCollidingRetractionPaneKeys } from '../agent-status/retraction-pane-ownership'
import {
  buildClosedMirrorSessionRecordsPatch,
  endedMirrorTabIds
} from '../agent-status/closed-mirror-session-records'
import { closedHostTabIds } from '../../hosted-terminals/recovery/surfaces/web-session-terminal-orphan-recovery-surface-index'
import { replacePendingBrowserActivity } from './frame-drawn-browser-activity'
import { adoptFrameDrawnClientHostedBrowserHandles } from './frame-drawn-desktop-browser-handles'
import { buildFrameDrawnWorkspaceFollowPatch } from './frame-drawn-workspace-follow'
import { isWebSessionTabsWorktreeRemovalFrame } from '../tracking/session-tabs-inventory-absence'
import type { WebSessionTabsBatchContext, WebSessionTabsSyncState } from '../state'
import { writableWebSessionTabsRecord } from '../snapshots/state-equality-core'
import { buildMirroredTerminalTabs } from '../tab-projection/terminal-build'
import {
  isMirroredTerminalSurfaceId,
  isReadyBrowserTab,
  isTerminalSurfaceTab
} from '../tab-projection/terminal-surfaces'

/** Apply status/unread, client-page handles, and explicit follow navigation; layout frames own tabs, layout, bindings, and ordinary focus. */
export function buildFrameDrawnWorkspaceStatusPatch(
  state: WebSessionTabsSyncState,
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  worktreeId: string,
  previousSnapshotTabIds: ReadonlySet<string>,
  now: number,
  batchContext?: WebSessionTabsBatchContext
): WebSessionTabsSyncState | Partial<WebSessionTabsSyncState> {
  const currentTerminalTabs = state.tabsByWorktree[worktreeId] ?? []
  const terminalSurfaceTabs = snapshot.tabs.filter(isTerminalSurfaceTab)
  const publishedTabIds = new Set(
    terminalSurfaceTabs.map((surface) => toWebTerminalSurfaceTabId(surface.parentTabId))
  )
  const removalFrame = isWebSessionTabsWorktreeRemovalFrame(snapshot)
  const browserRows = new Map(
    (removalFrame ? [] : snapshot.tabs)
      .filter(isReadyBrowserTab)
      .map((tab) => [tab.browserPageId, tab])
  )
  for (const workspace of state.browserTabsByWorktree[worktreeId] ?? []) {
    for (const page of state.browserPagesByWorkspace[workspace.id] ?? []) {
      if (getBrowserPageRemoteOwnerEnvironmentId(state, page, environmentId) !== environmentId) {
        continue
      }
      if (removalFrame) {
        mirrorBrowserAgentPageActive(page.id, 'retracted', worktreeId)
        continue
      }
      const row = browserRows.get(page.id)
      browserRows.delete(page.id)
      const active = !row || row.placement?.kind === 'client' ? null : row.agentDriving === true
      mirrorBrowserAgentPageActive(page.id, active, worktreeId, row?.agentDrivingActivityId)
    }
  }

  replacePendingBrowserActivity(environmentId, worktreeId, browserRows.values())

  // Frames may remove retracted tabs before or after the host snapshot; inspect both.
  const retractedTabIds = [
    ...new Set([
      ...previousSnapshotTabIds,
      ...currentTerminalTabs.map((tab) => tab.id).filter(isMirroredTerminalSurfaceId)
    ])
  ].filter((tabId) => !publishedTabIds.has(tabId))

  const retractionPaneKeys = collectCollidingRetractionPaneKeys(
    state,
    [...retractedTabIds, ...endedMirrorTabIds(state, snapshot)],
    environmentId,
    worktreeId,
    batchContext
  )
  const agentStatusPatch = buildMirroredAgentStatusPatch(
    state,
    currentTerminalTabs,
    terminalSurfaceTabs,
    // Only consulted for pane bindings retained through a pruned leaf; never written.
    buildMirroredTerminalTabs(
      snapshot,
      environmentId,
      new Map(currentTerminalTabs.map((tab) => [tab.id, tab])),
      state.terminalLayoutsByTabId,
      state.ptyIdsByTabId,
      0,
      now
    ),
    environmentId,
    worktreeId,
    new Set(removalFrame ? [] : retractedTabIds),
    now,
    batchContext
  )
  const retiredTabs = new Set(retractedTabIds)
  // Hide retired tabs only for the sweep, which requires absence; frames may still hold them.
  const sweepTabsByWorktree = {
    ...state.tabsByWorktree,
    [worktreeId]: currentTerminalTabs.filter((tab) => !retiredTabs.has(tab.id))
  }
  const retractedTabSweepPatch = removalFrame
    ? null
    : buildRetractedMirroredTabSweepPatch(
        state,
        sweepTabsByWorktree,
        agentStatusPatch,
        retractedTabIds,
        retractionPaneKeys,
        batchContext
      )
  // Nothing confirms an omission here, so only the host's closed record retires a mirror's records.
  const closedTabIds = new Set([...closedHostTabIds(snapshot)].map(toWebTerminalSurfaceTabId))
  const sessionRecordsPatch = removalFrame
    ? null
    : buildClosedMirrorSessionRecordsPatch(
        state,
        agentStatusPatch,
        sweepTabsByWorktree,
        snapshot,
        retractedTabIds.filter((tabId) => closedTabIds.has(tabId)),
        retractionPaneKeys
      )
  const remirroredClosedTabLiftPatch = buildRemirroredClosedTabMarkerLiftPatch(
    retractedTabSweepPatch?.recentlyClosedAgentStatusTabIds ??
      state.recentlyClosedAgentStatusTabIds,
    publishedTabIds
  )

  let nextUnreadTerminalTabs = state.unreadTerminalTabs
  for (const tabId of retractedTabIds) {
    if (!nextUnreadTerminalTabs[tabId]) {
      continue
    }
    if (nextUnreadTerminalTabs === state.unreadTerminalTabs) {
      nextUnreadTerminalTabs = writableWebSessionTabsRecord(
        state,
        'unreadTerminalTabs',
        batchContext
      )
    }
    delete nextUnreadTerminalTabs[tabId]
  }

  const patch: Partial<WebSessionTabsSyncState> = {
    ...adoptFrameDrawnClientHostedBrowserHandles(
      state,
      snapshot,
      environmentId,
      worktreeId,
      batchContext
    ),
    ...agentStatusPatch,
    ...retractedTabSweepPatch,
    ...sessionRecordsPatch,
    ...remirroredClosedTabLiftPatch,
    ...(nextUnreadTerminalTabs !== state.unreadTerminalTabs
      ? { unreadTerminalTabs: nextUnreadTerminalTabs }
      : {}),
    ...buildFrameDrawnWorkspaceFollowPatch(state, snapshot, environmentId, worktreeId)
  }
  return Object.keys(patch).length === 0 ? state : patch
}
