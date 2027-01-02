import { browserInitializationReceiptStale } from '../tab-projection/browser-initialization-presentation'
import { buildWebSessionExistingTabIndex } from '../placement/web-session-existing-tab-index'
import { resolveWebSessionVisibleTabId } from '../navigation/web-session-focus-intent'
import { chooseTargetGroupId, buildHostGroupIdByTabId } from '../placement/tab-group-layout-tree'
import { buildMirroredBrowserTabs } from '../tab-projection/mirrored-browser-tabs'
import { buildMirroredEditorTabs } from '../tab-projection/tab-builders'
import {
  buildMirroredAgentTabs,
  isReadyBrowserTab,
  isReadyEditorTab
} from '../tab-projection/terminal-surfaces'
import { hostSnapshotAffirmsAgentSessions } from '#shared/remote-runtime/session-graph/host-session-snapshot-authority'
import type { prepareWebSessionTabsSnapshotBase } from './apply-preparation-base'
import { hasLocalDraft } from '../../../store/slices/editor/closing/edits-dropped-on-close'
import {
  advanceWebSessionOpenFilesIndex,
  webSessionOpenFilesForWorktree
} from './state-equality-files'
import { isBrowserTabGone, matchBrowserTabsToHostTabs } from './browser-workspace-matching'
import { giveDisplacedUnsavedTabsNewIds, reconcileOpenFiles } from './editor-file-reconciliation'
import { shouldRetainStructuredAgentSessionLaunchTab } from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import { executionHostIdForSessionTabsOwner } from '../../native-chat/local-sessions/local-structured-session-owner'
import { isAgentSessionTabOfAnotherHost } from '../identity/mirror-row-ownership'
import { isUnlistedCreatedChat } from '@/lib/agent-session/launch/pane/structured-agent-session-unlisted-created-chats'
import { prepareAgentTabSnapshot } from './agent-tab-snapshot'

export function prepareWebSessionTabsSnapshotBrowser(
  base: ReturnType<typeof prepareWebSessionTabsSnapshotBase>
) {
  const {
    state,
    snapshot,
    environmentId,
    worktreeId,
    now,
    mirroredTerminalTabEntries,
    mirroredTerminalIds,
    removedTerminalIds,
    reconcilesNonAgentTabs,
    batchContext,
    navigationIntentTab
  } = base
  const targetGroupId = chooseTargetGroupId(state, snapshot)
  const hostGroupIdByTabId = buildHostGroupIdByTabId(snapshot.tabGroups)
  const currentUnifiedTabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const snapshotExecutionHostId = executionHostIdForSessionTabsOwner(environmentId)
  const {
    mayAdoptInitialHostGroups,
    directlyOpened,
    directlyOpenedWithIncomingGroup,
    framePublishesDirectChat,
    publishedAgentSessionIds,
    claimedAgentSessionIds,
    projection
  } = prepareAgentTabSnapshot({
    state,
    snapshot,
    environmentId,
    executionHostId: snapshotExecutionHostId,
    currentTabs: currentUnifiedTabs,
    hostGroupIdByTabId,
    requestReceivedFrame: base.options?.requestReceivedFrame
  })
  const agentSessionsAffirmed = hostSnapshotAffirmsAgentSessions(snapshot)
  const existingTabIndex = buildWebSessionExistingTabIndex({ unifiedTabs: currentUnifiedTabs })
  const reconcilesBrowserTabs =
    reconcilesNonAgentTabs && !browserInitializationReceiptStale(snapshot)
  const readyBrowserTabs = reconcilesBrowserTabs ? snapshot.tabs.filter(isReadyBrowserTab) : []
  const nextRemoteBrowserPageIds = new Set(readyBrowserTabs.map((tab) => tab.browserPageId))
  const mirroredBrowserTabs = reconcilesBrowserTabs
    ? buildMirroredBrowserTabs(
        snapshot,
        environmentId,
        state,
        hostGroupIdByTabId,
        targetGroupId,
        mirroredTerminalTabEntries.length,
        now,
        base.options?.reconcileBrowserPage
      )
    : []
  const mirroredBrowserWorkspaceIds = new Set(
    mirroredBrowserTabs.map((entry) => entry.workspace.id)
  )
  const currentBrowserTabs = state.browserTabsByWorktree[worktreeId] ?? []
  const mergedBrowserWorkspaceToMirrored = matchBrowserTabsToHostTabs(
    state,
    currentBrowserTabs,
    environmentId,
    mirroredBrowserTabs,
    mirroredBrowserWorkspaceIds
  )
  const removedBrowserWorkspaceIds = new Set(
    (reconcilesBrowserTabs ? currentBrowserTabs : [])
      .filter(
        (tab) =>
          mirroredBrowserWorkspaceIds.has(tab.id) ||
          mergedBrowserWorkspaceToMirrored.has(tab.id) ||
          isBrowserTabGone(state, tab, environmentId, snapshot, nextRemoteBrowserPageIds)
      )
      .map((tab) => tab.id)
  )
  const retainedBrowserTabs = currentBrowserTabs.filter(
    (tab) => !removedBrowserWorkspaceIds.has(tab.id)
  )
  const nextBrowserTabs =
    retainedBrowserTabs.length + mirroredBrowserTabs.length > 0
      ? [...retainedBrowserTabs, ...mirroredBrowserTabs.map((entry) => entry.workspace)]
      : null
  const readyEditorTabs = reconcilesNonAgentTabs ? snapshot.tabs.filter(isReadyEditorTab) : []
  const worktreeOpenFiles = webSessionOpenFilesForWorktree(state, worktreeId, batchContext)
  const mirroredEditorTabs = buildMirroredEditorTabs(
    snapshot,
    environmentId,
    state.openFiles,
    existingTabIndex,
    hostGroupIdByTabId,
    targetGroupId,
    mirroredTerminalTabEntries.length + mirroredBrowserTabs.length,
    now,
    (fileId) => hasLocalDraft(state, fileId),
    navigationIntentTab?.id ?? resolveWebSessionVisibleTabId(state, worktreeId)
  )
  const mirroredAgentTabs = buildMirroredAgentTabs(
    snapshot,
    snapshotExecutionHostId,
    hostGroupIdByTabId,
    targetGroupId,
    mirroredTerminalTabEntries.length + mirroredBrowserTabs.length + mirroredEditorTabs.length,
    currentUnifiedTabs,
    now,
    projection
  )
  if (directlyOpened) {
    mirroredAgentTabs.push(...directlyOpened.values())
  }
  const mirroredEditorFileIds = new Set(mirroredEditorTabs.map((entry) => entry.file.id))
  const mirroredEditorHostTabIds = new Set(mirroredEditorTabs.map((entry) => entry.hostTabId))
  const { removedEditorFileIds, nextWorktreeOpenFileIds, nextOpenFiles } = reconcileOpenFiles(
    base,
    worktreeOpenFiles,
    mirroredEditorTabs,
    mirroredEditorFileIds
  )
  advanceWebSessionOpenFilesIndex(batchContext, nextOpenFiles, worktreeId)
  const displacedEditorTabIds = giveDisplacedUnsavedTabsNewIds(
    state,
    currentUnifiedTabs,
    worktreeOpenFiles,
    mirroredEditorFileIds,
    mirroredEditorHostTabIds
  )
  const rekeyedUnifiedTabs =
    displacedEditorTabIds.size === 0
      ? currentUnifiedTabs
      : currentUnifiedTabs.map((tab) => {
          const id = displacedEditorTabIds.get(tab.id)
          return id ? { ...tab, id } : tab
        })
  const retainedUnifiedTabs = rekeyedUnifiedTabs.filter((tab) => {
    if (tab.contentType === 'agent-session') {
      if (
        !claimedAgentSessionIds.has(tab.entityId) &&
        isAgentSessionTabOfAnotherHost(state, tab, snapshotExecutionHostId)
      ) {
        return true
      }
      // Matching host identity replaces provisional tabs immediately or both panes render before lifecycle publication.
      return (
        !publishedAgentSessionIds.has(tab.entityId) &&
        (!agentSessionsAffirmed ||
          shouldRetainStructuredAgentSessionLaunchTab(worktreeId, tab.entityId) ||
          isUnlistedCreatedChat(worktreeId, tab.entityId))
      )
    }
    if (tab.contentType === 'browser') {
      return (
        !removedBrowserWorkspaceIds.has(tab.entityId) &&
        !mirroredBrowserWorkspaceIds.has(tab.entityId)
      )
    }
    if (tab.contentType === 'editor' || tab.contentType === 'diff') {
      return (
        !removedEditorFileIds.has(tab.entityId) &&
        !mirroredEditorFileIds.has(tab.entityId) &&
        !mirroredEditorHostTabIds.has(tab.id)
      )
    }
    if (tab.contentType !== 'terminal') {
      return true
    }
    if (removedTerminalIds.has(tab.entityId) || removedTerminalIds.has(tab.id)) {
      return false
    }
    return !mirroredTerminalIds.has(tab.entityId) && !mirroredTerminalIds.has(tab.id)
  })
  const existingViewModeByTabId = new Map(
    currentUnifiedTabs
      .filter((tab) => tab.contentType === 'terminal' && tab.viewMode)
      .map((tab) => [tab.id, tab.viewMode] as const)
  )
  return {
    ...base,
    targetGroupId,
    mayAdoptInitialHostGroups,
    directlyOpened,
    directlyOpenedWithIncomingGroup,
    framePublishesDirectChat,
    hostGroupIdByTabId,
    currentUnifiedTabs: rekeyedUnifiedTabs,
    displacedEditorTabIds,
    existingTabIndex:
      displacedEditorTabIds.size === 0
        ? existingTabIndex
        : buildWebSessionExistingTabIndex({ unifiedTabs: rekeyedUnifiedTabs }),
    readyBrowserTabs,
    nextRemoteBrowserPageIds,
    mirroredBrowserTabs,
    mirroredBrowserWorkspaceIds,
    mergedBrowserWorkspaceToMirrored,
    currentBrowserTabs,
    removedBrowserWorkspaceIds,
    retainedBrowserTabs,
    nextBrowserTabs,
    readyEditorTabs,
    worktreeOpenFiles,
    mirroredEditorTabs,
    mirroredAgentTabs,
    mirroredEditorFileIds,
    mirroredEditorHostTabIds,
    removedEditorFileIds,
    nextWorktreeOpenFileIds,
    nextOpenFiles,
    retainedUnifiedTabs,
    existingViewModeByTabId
  }
}
