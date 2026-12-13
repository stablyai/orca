// Reuse the just-hydrated store layout for unchanged canonical workspaces on initial/full flushes;
// legacy shapes, mismatches, pending intents, or held tabs fall back to fullLayoutFrameBuildPatch.

import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import { isValidTerminalTabId } from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '@/runtime/native-chat/local-sessions/local-structured-session-owner'
import { peekWebSessionFocusIntent } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import { readBrowserClientHostId } from '../../browser/client-hosting/browser-client-host-identity'
import { hasPendingTabFactsForWorktree } from '../intents/layout-owner-pending-tab-facts'
import { pendingEditorEntityIds } from '../intents/layout-owner-pending-tabs'
import { withoutOtherDesktopsOwnTabs } from './other-desktop-browser-tabs'
import type { LayoutFrameBuildHolds } from './workspace-layout-frame-builds'
import {
  matchHydratedGroups,
  matchesUnifiedTab,
  samePublishedBrowserTab,
  samePublishedEditorFile
} from './workspace-layout-frame-hydrated-tab-match'
import {
  matchesTerminalTab,
  normalizeReusedHydratedPatch,
  scopeStateForFullBuild
} from './workspace-layout-frame-hydrated-terminal-match'

export { normalizeReusedHydratedPatch, scopeStateForFullBuild }

const LOCAL_CHAT_FOCUS_OWNER = { environmentId: LOCAL_STRUCTURED_SESSION_OWNER } as const

export type HydratedReusePartition = {
  reused: string[]
  needsFullBuild: string[]
  normalizeTerminalLayoutTabIds: string[]
  normalizeUnifiedWorkspaces: string[]
}

function canReuseHydratedWorkspace(
  state: AppState,
  key: string,
  layout: PublishedWorkspaceLayout | undefined,
  holds: LayoutFrameBuildHolds,
  ownHostClientId: string | null,
  pendingEntities: ReadonlySet<string>,
  openFilesByWorktree: ReadonlyMap<string, OpenFile[]>,
  fileIdCounts: ReadonlyMap<string, number>,
  filePathCounts: ReadonlyMap<string, number>,
  normalizeTerminalLayoutTabIds: string[],
  normalizeUnifiedWorkspaces: string[]
): boolean {
  if (
    !layout ||
    layout.worktreeId !== key ||
    layout.groups.length === 0 ||
    layout.tabs.length === 0 ||
    layout.editorDrafts !== undefined ||
    layout.browserTabStates !== undefined ||
    layout.browserPagesByWorkspace !== undefined ||
    holds.held.isGroupLayoutHeld(key) ||
    hasPendingTabFactsForWorktree(key) ||
    peekWebSessionFocusIntent(LOCAL_CHAT_FOCUS_OWNER, key) != null ||
    (key === state.activeWorktreeId &&
      !state.activeTabIdByWorktree[key] &&
      state.activeTabId !== null) ||
    withoutOtherDesktopsOwnTabs(layout, ownHostClientId, holds.hidesHosted) !== layout
  ) {
    return false
  }
  const tabPlacementById = matchHydratedGroups(state, key, layout, holds.held.isTabHeld)
  if (!tabPlacementById) {
    return false
  }
  const uTabs = state.unifiedTabsByWorktree[key]
  if (
    !uTabs ||
    uTabs.length !== layout.tabs.length ||
    tabPlacementById.size !== layout.tabs.length
  ) {
    return false
  }
  const terminalTabs: { published: PublishedTab; uTab: Tab }[] = []
  const terminalEntityIds = new Set<string>()
  const editorEntityIds = new Set<string>()
  const browserEntityIds = new Set<string>()
  let needsUnifiedNormalize = false
  for (let i = 0; i < layout.tabs.length; i += 1) {
    const pt = layout.tabs[i]!
    const ut = uTabs[i]!
    const placement = tabPlacementById.get(pt.id)
    const tabMatch = placement
      ? matchesUnifiedTab(ut, pt, key, placement.groupId, placement.sortOrder)
      : 'mismatch'
    if (
      !placement ||
      pt.editorView !== undefined ||
      pt.kind === 'pull-request' ||
      holds.held.isTabHeld(key, pt.id) ||
      holds.held.isTabHeld(key, pt.entityId) ||
      tabMatch === 'mismatch'
    ) {
      return false
    }
    if (tabMatch === 'normalize') {
      needsUnifiedNormalize = true
    }
    if (pt.kind === 'terminal') {
      if (
        pt.id !== pt.entityId ||
        !isValidTerminalTabId(pt.id) ||
        terminalEntityIds.has(pt.entityId) ||
        holds.keepsTerminalLayout(pt.entityId)
      ) {
        return false
      }
      terminalEntityIds.add(pt.entityId)
      terminalTabs.push({ published: pt, uTab: ut })
    } else if (isEditorTabContentType(pt.kind)) {
      if (
        pt.kind !== 'editor' ||
        editorEntityIds.has(pt.entityId) ||
        pendingEntities.has(pt.entityId)
      ) {
        return false
      }
      editorEntityIds.add(pt.entityId)
    } else if (pt.kind === 'browser') {
      if (browserEntityIds.has(pt.entityId)) {
        return false
      }
      browserEntityIds.add(pt.entityId)
    }
  }
  const termRows = state.tabsByWorktree[key] ?? []
  if (termRows.length !== terminalTabs.length) {
    return false
  }
  const seenPtyIds = new Set<string>()
  const workspaceStripTabs: string[] = []
  for (let i = 0; i < terminalTabs.length; i += 1) {
    const { published, uTab } = terminalTabs[i]!
    if (
      !matchesTerminalTab(
        state,
        termRows[i]!,
        uTab,
        published,
        key,
        i,
        seenPtyIds,
        workspaceStripTabs
      )
    ) {
      return false
    }
  }
  const activeTerminalId = state.activeTabIdByWorktree[key]
  if (
    termRows.length === 0
      ? activeTerminalId !== undefined && activeTerminalId !== null
      : activeTerminalId !== undefined &&
        activeTerminalId !== null &&
        !terminalEntityIds.has(activeTerminalId)
  ) {
    return false
  }
  const wsFiles = openFilesByWorktree.get(key) ?? []
  if (wsFiles.length !== layout.editorFiles.length) {
    return false
  }
  for (let i = 0; i < wsFiles.length; i += 1) {
    const file = wsFiles[i]!
    if (
      !editorEntityIds.has(file.id) ||
      !samePublishedEditorFile(
        file,
        layout.editorFiles[i]!,
        key,
        fileIdCounts,
        filePathCounts,
        state.editorDrafts
      )
    ) {
      return false
    }
  }
  const activeFileId = state.activeFileIdByWorktree[key]
  if (
    wsFiles.length === 0
      ? activeFileId !== undefined && activeFileId !== null
      : activeFileId !== undefined && activeFileId !== null && !editorEntityIds.has(activeFileId)
  ) {
    return false
  }
  const wsBrowsers = state.browserTabsByWorktree[key] ?? []
  if (
    wsBrowsers.length !== layout.browserTabs.length ||
    wsBrowsers.length !== browserEntityIds.size
  ) {
    return false
  }
  for (let i = 0; i < wsBrowsers.length; i += 1) {
    const bt = wsBrowsers[i]!
    if (
      bt.worktreeId !== key ||
      !browserEntityIds.has(bt.id) ||
      !samePublishedBrowserTab(
        bt,
        layout.browserTabs[i]!,
        state.browserPagesByWorkspace[bt.id],
        state.remoteBrowserPageHandlesByPageId
      )
    ) {
      return false
    }
  }
  const activeBrowserId = state.activeBrowserTabIdByWorktree[key]
  if (
    wsBrowsers.length === 0
      ? activeBrowserId !== undefined && activeBrowserId !== null
      : activeBrowserId !== undefined &&
        activeBrowserId !== null &&
        !browserEntityIds.has(activeBrowserId)
  ) {
    return false
  }
  const activeTabType = state.activeTabTypeByWorktree[key]
  if (
    (activeTabType === 'editor' && !activeFileId) ||
    (activeTabType === 'browser' && wsBrowsers.length === 0) ||
    (activeTabType !== undefined &&
      activeTabType !== 'terminal' &&
      activeTabType !== 'editor' &&
      activeTabType !== 'browser')
  ) {
    return false
  }
  if (workspaceStripTabs.length > 0) {
    normalizeTerminalLayoutTabIds.push(...workspaceStripTabs)
  }
  if (needsUnifiedNormalize) {
    normalizeUnifiedWorkspaces.push(key)
  }
  return true
}

/** Partition `keys` into unchanged hydrated workspaces vs workspaces needing `fullLayoutFrameBuildPatch`. */
export function partitionReusableHydratedWorkspaces(
  state: AppState,
  cache: WorkspaceLayoutCache,
  keys: readonly string[],
  holds: LayoutFrameBuildHolds
): HydratedReusePartition {
  if (holds.bindsRows || keys.length === 0) {
    return {
      reused: [],
      needsFullBuild: [...keys],
      normalizeTerminalLayoutTabIds: [],
      normalizeUnifiedWorkspaces: []
    }
  }
  const ownHostClientId = readBrowserClientHostId()
  const pendingEntities = pendingEditorEntityIds()
  const openFilesByWorktree = new Map<string, OpenFile[]>()
  const fileIdCounts = new Map<string, number>()
  const filePathCounts = new Map<string, number>()
  for (const file of state.openFiles) {
    let bucket = openFilesByWorktree.get(file.worktreeId)
    if (!bucket) {
      bucket = []
      openFilesByWorktree.set(file.worktreeId, bucket)
    }
    bucket.push(file)
    fileIdCounts.set(file.id, (fileIdCounts.get(file.id) ?? 0) + 1)
    filePathCounts.set(file.filePath, (filePathCounts.get(file.filePath) ?? 0) + 1)
  }
  const reused: string[] = []
  const needsFullBuild: string[] = []
  const normalizeTerminalLayoutTabIds: string[] = []
  const normalizeUnifiedWorkspaces: string[] = []
  for (const key of keys) {
    if (
      canReuseHydratedWorkspace(
        state,
        key,
        Object.hasOwn(cache, key) ? cache[key] : undefined,
        holds,
        ownHostClientId,
        pendingEntities,
        openFilesByWorktree,
        fileIdCounts,
        filePathCounts,
        normalizeTerminalLayoutTabIds,
        normalizeUnifiedWorkspaces
      )
    ) {
      reused.push(key)
    } else {
      needsFullBuild.push(key)
    }
  }
  return { reused, needsFullBuild, normalizeTerminalLayoutTabIds, normalizeUnifiedWorkspaces }
}
