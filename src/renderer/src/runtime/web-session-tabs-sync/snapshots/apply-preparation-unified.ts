import type { prepareWebSessionTabsSnapshotBrowser } from './apply-preparation-browser'
import { resolveHostActiveTabs } from './apply-preparation-host-active'
import { buildTerminalUnifiedTab } from '../tab-projection/tab-builders'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import {
  resolveWebSessionSiblingVisibleTabId,
  resolveWebSessionVisibleTabId
} from '../navigation/web-session-focus-intent'
import { isWebSessionBrowserPlacementGroupReserved } from '../../browser/placement/web-session-browser-placement'
import {
  buildHostToLocalTabIdMap,
  updateHostSessionTabIdMappings
} from '../placement/layout-groups'
import {
  buildMergedBrowserUnifiedTabMap,
  resolveMergedActiveBrowserWorkspaceId,
  resolveMergedVisibleUnifiedTabId
} from '../tab-projection/mirrored-browser-tab-dedupe'

type BrowserPreparation = ReturnType<typeof prepareWebSessionTabsSnapshotBrowser>

/** The mirror of the tab this client asked to open, in the slot of its kind. */
function resolveNavigationIntentMirrors({
  navigationIntentTab: intent,
  mirroredBrowserTabs,
  mirroredEditorTabs,
  mirroredAgentTabs
}: BrowserPreparation) {
  return {
    intentMirroredTerminalId:
      intent?.type === 'terminal' ? toWebTerminalSurfaceTabId(intent.parentTabId) : null,
    intentMirroredBrowser:
      intent?.type === 'browser'
        ? (mirroredBrowserTabs.find(
            (entry) => entry.hostTabId === intent.id || entry.remotePageId === intent.browserPageId
          ) ?? null)
        : null,
    intentMirroredEditor:
      intent?.type === 'markdown' || intent?.type === 'file'
        ? (mirroredEditorTabs.find((entry) => entry.hostTabId === intent.id) ?? null)
        : null,
    intentMirroredAgent:
      intent?.type === 'agent-session'
        ? (mirroredAgentTabs.find((entry) => entry.hostTabId === intent.id) ?? null)
        : null
  }
}

/** Caller intent targets the requested tab even when an older host leaves its own active tab unchanged. */
function resolveHonoredIntentTabs(
  { honorSnapshotActiveFocus }: BrowserPreparation,
  mirrors: ReturnType<typeof resolveNavigationIntentMirrors>
) {
  if (!honorSnapshotActiveFocus) {
    return {
      intentTerminalId: null,
      intentBrowserWorkspaceId: null,
      intentEditorFileId: null,
      intentUnifiedTabId: null
    }
  }
  const { intentMirroredBrowser, intentMirroredEditor, intentMirroredAgent } = mirrors
  const intentTerminalId = mirrors.intentMirroredTerminalId
  return {
    intentTerminalId,
    intentBrowserWorkspaceId: intentMirroredBrowser?.workspace.id ?? null,
    intentEditorFileId: intentMirroredEditor?.file.id ?? null,
    // The intent names one tab, so at most one of these is set.
    intentUnifiedTabId:
      intentMirroredBrowser?.unifiedTab.id ??
      intentTerminalId ??
      intentMirroredAgent?.unifiedTab.id ??
      intentMirroredEditor?.unifiedTab.id ??
      null
  }
}

/** The tab an empty view opens on: the host's active one, else the first of the kind it shows. */
function resolveHostVisibleTabId(
  base: BrowserPreparation,
  hostActive: ReturnType<typeof resolveHostActiveTabs>,
  nextActiveTerminalId: string | null
): string | null {
  const { state, snapshot, worktreeId } = base
  switch (snapshot.activeTabType) {
    case 'agent-session':
      return (
        hostActive.activeMirroredAgentTabId ??
        base.mirroredAgentTabs[0]?.unifiedTab.id ??
        nextActiveTerminalId
      )
    case 'browser':
      return (
        hostActive.activeMirroredBrowserTabId ??
        base.mirroredBrowserTabs[0]?.unifiedTab.id ??
        state.activeTabIdByWorktree[worktreeId] ??
        nextActiveTerminalId
      )
    case 'markdown':
    case 'file':
      return (
        hostActive.activeMirroredEditorTabId ??
        base.mirroredEditorTabs[0]?.unifiedTab.id ??
        state.activeTabIdByWorktree[worktreeId] ??
        nextActiveTerminalId
      )
    case 'terminal':
    case null:
      break
  }
  return nextActiveTerminalId
}

export function prepareWebSessionTabsSnapshotUnified(base: BrowserPreparation) {
  const {
    state,
    snapshot,
    environmentId,
    worktreeId,
    terminalSurfaceTabs,
    mirroredTerminalTabs,
    mirroredTerminalTabEntries,
    nextTerminalTabs,
    mirroredBrowserTabs,
    mergedBrowserWorkspaceToMirrored,
    currentUnifiedTabs,
    displacedEditorTabIds,
    mirroredEditorTabs,
    mirroredAgentTabs,
    nextBrowserTabs,
    nextWorktreeOpenFileIds,
    retainedUnifiedTabs,
    existingViewModeByTabId,
    hostGroupIdByTabId,
    targetGroupId,
    mayAdoptInitialHostGroups,
    directlyOpened,
    framePublishesDirectChat
  } = base
  const mirroredTerminalUnifiedTabs = mirroredTerminalTabs.map((entry) =>
    buildTerminalUnifiedTab(
      entry.tab,
      hostGroupIdByTabId.get(entry.hostTabId) ?? targetGroupId,
      environmentId,
      entry.tab.viewMode ?? existingViewModeByTabId.get(entry.tab.id)
    )
  )
  const mirroredBrowserUnifiedTabs = mirroredBrowserTabs.map((entry) => entry.unifiedTab)
  const mirroredEditorUnifiedTabs = mirroredEditorTabs.map((entry) => entry.unifiedTab)
  const mirroredAgentUnifiedTabs = mirroredAgentTabs.map((entry) => entry.unifiedTab)
  const mirroredUnifiedTabs = [
    ...mirroredTerminalUnifiedTabs,
    ...mirroredBrowserUnifiedTabs,
    ...mirroredEditorUnifiedTabs,
    ...mirroredAgentUnifiedTabs
  ]
  // A chat retained from a newer list is not evidence that this frame could have placed any tab.
  const adoptsInitialHostGroups =
    mayAdoptInitialHostGroups &&
    (framePublishesDirectChat || mirroredUnifiedTabs.length > (directlyOpened?.size ?? 0))
  const nextUnifiedTabs =
    retainedUnifiedTabs.length + mirroredUnifiedTabs.length > 0
      ? [...retainedUnifiedTabs, ...mirroredUnifiedTabs]
      : null
  const validUnifiedTabIds = new Set(nextUnifiedTabs?.map((tab) => tab.id) ?? [])
  const hostActive = resolveHostActiveTabs(base)
  const intentMirrors = resolveNavigationIntentMirrors(base)
  const honoredIntent = resolveHonoredIntentTabs(base, intentMirrors)
  const currentActiveTerminalStillExists =
    state.activeTabIdByWorktree[worktreeId] &&
    (nextTerminalTabs ?? []).some((tab) => tab.id === state.activeTabIdByWorktree[worktreeId])
      ? state.activeTabIdByWorktree[worktreeId]
      : null
  const nextActiveTerminalId =
    honoredIntent.intentTerminalId ??
    currentActiveTerminalStillExists ??
    (snapshot.activeTabType === 'terminal' ? hostActive.activeMirroredTerminalId : null) ??
    mirroredTerminalTabEntries[0]?.id ??
    // Another runtime's terminals can outlive this frame's own (#31983).
    nextTerminalTabs?.[0]?.id ??
    null
  const mergedBrowserUnifiedTabIds = buildMergedBrowserUnifiedTabMap(
    currentUnifiedTabs,
    mergedBrowserWorkspaceToMirrored
  )
  const currentActiveBrowserStillExists = resolveMergedActiveBrowserWorkspaceId(
    state.activeBrowserTabIdByWorktree[worktreeId],
    mergedBrowserWorkspaceToMirrored,
    nextBrowserTabs
  )
  const nextActiveBrowserWorkspaceId =
    honoredIntent.intentBrowserWorkspaceId ??
    currentActiveBrowserStillExists ??
    (snapshot.activeTabType === 'browser' ? hostActive.activeMirroredBrowserWorkspaceId : null) ??
    mirroredBrowserTabs[0]?.workspace.id ??
    null
  const activeEditorFileIdForWorktree = state.activeFileIdByWorktree[worktreeId]
  const currentActiveEditorStillExists =
    activeEditorFileIdForWorktree && nextWorktreeOpenFileIds.has(activeEditorFileIdForWorktree)
      ? activeEditorFileIdForWorktree
      : null
  const nextActiveEditorFileId =
    honoredIntent.intentEditorFileId ??
    currentActiveEditorStillExists ??
    (snapshot.activeTabType === 'markdown' || snapshot.activeTabType === 'file'
      ? hostActive.activeMirroredEditorFileId
      : null) ??
    mirroredEditorTabs[0]?.file.id ??
    null
  const displacedVisibleTabId =
    displacedEditorTabIds.size > 0
      ? displacedEditorTabIds.get(resolveWebSessionVisibleTabId(state, worktreeId) ?? '')
      : undefined
  const currentVisibleUnifiedTabId =
    displacedVisibleTabId ??
    resolveMergedVisibleUnifiedTabId(
      resolveWebSessionVisibleTabId(state, worktreeId, nextUnifiedTabs ?? []),
      () => resolveWebSessionVisibleTabId(state, worktreeId),
      mergedBrowserUnifiedTabIds,
      validUnifiedTabIds
    )
  const currentVisibleStructuredTabId =
    currentVisibleUnifiedTabId &&
    nextUnifiedTabs?.find(
      (tab) => tab.id === currentVisibleUnifiedTabId && tab.contentType === 'agent-session'
    )
      ? currentVisibleUnifiedTabId
      : null
  const activeGroupId = state.activeGroupIdByWorktree[worktreeId]
  // Reserved preview splits can be active before browser arrival; emptiness must not become terminal focus intent.
  const reservedEmptyPreviewFallbackTabId =
    currentVisibleUnifiedTabId == null &&
    activeGroupId != null &&
    isWebSessionBrowserPlacementGroupReserved({ worktreeId, groupId: activeGroupId })
      ? resolveWebSessionSiblingVisibleTabId(state, worktreeId, nextUnifiedTabs ?? [])
      : null
  // Why: a client-initiated activation also drives the visible unified tab, overriding the sticky current-visible tab.
  const nextActiveUnifiedTabId =
    honoredIntent.intentUnifiedTabId ??
    currentVisibleUnifiedTabId ??
    reservedEmptyPreviewFallbackTabId ??
    resolveHostVisibleTabId(base, hostActive, nextActiveTerminalId)
  const mirroredUnifiedIds = new Set(mirroredUnifiedTabs.map((tab) => tab.id))
  const hostToLocalTabId = buildHostToLocalTabIdMap({
    terminalSurfaces: terminalSurfaceTabs,
    terminalTabs: mirroredTerminalTabEntries,
    browserTabs: mirroredBrowserTabs,
    editorTabs: mirroredEditorTabs,
    agentTabs: mirroredAgentTabs
  })
  updateHostSessionTabIdMappings({
    environmentId,
    worktreeId,
    terminalSurfaces: terminalSurfaceTabs,
    terminalTabs: mirroredTerminalTabEntries,
    browserTabs: mirroredBrowserTabs,
    editorTabs: mirroredEditorTabs,
    agentTabs: mirroredAgentTabs,
    hostGroupIdByTabId
  })

  return {
    ...base,
    ...hostActive,
    ...intentMirrors,
    ...honoredIntent,
    adoptsInitialHostGroups,
    mirroredTerminalUnifiedTabs,
    mirroredBrowserUnifiedTabs,
    mirroredEditorUnifiedTabs,
    mirroredAgentUnifiedTabs,
    mirroredUnifiedTabs,
    nextUnifiedTabs,
    validUnifiedTabIds,
    currentActiveTerminalStillExists,
    nextActiveTerminalId,
    currentActiveBrowserStillExists,
    nextActiveBrowserWorkspaceId,
    currentActiveEditorStillExists,
    nextActiveEditorFileId,
    currentVisibleUnifiedTabId,
    currentVisibleStructuredTabId,
    reservedEmptyPreviewFallbackTabId,
    nextActiveUnifiedTabId,
    mirroredUnifiedIds,
    mergedBrowserUnifiedTabIds,
    hostToLocalTabId
  }
}
