// Consume pending paired-server `navigationIntent: 'follow'` intents when a layout frame draws the target tab.

import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import {
  clearPendingFrameDrawnFollow,
  FRAME_DRAWN_FOLLOW_INTENT_TTL_MS,
  peekPendingFrameDrawnFollow,
  resolveFrameDrawnFollowTab
} from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-follow-intent'
import { replaceRecordEntries } from '../../record-transitions/keyed-record-transitions'
import type { AppState } from '../../types'
import { terminalLayoutsPatch } from '../../workspace-layout/frames/frame-terminal-rows'
import { ownsGlobalSelection } from '../../workspaces/selection/global-selection-owner'
import { tabActivationPatch } from './tabs-focus-actions'
import {
  buildActiveSurfacePatch,
  buildWorktreeActiveSurfacePatch,
  type ActiveSurfaceSourceState
} from './tabs-surface'

export type FrameDrawnFollowedTabSelection = {
  worktreeId: string
  tabId: string
  leafId?: string
}

export type FrameDrawnFollowSelectionState = ActiveSurfaceSourceState &
  Pick<
    AppState,
    | 'activeWorktreeId'
    | 'activeTabId'
    | 'activeBrowserTabId'
    | 'activeFileId'
    | 'activeTabType'
    | 'terminalLayoutsByTabId'
  >

function workspaceSelectionKey(
  state: Pick<AppState, 'activeGroupIdByWorktree' | 'groupsByWorktree'>,
  worktreeId: string
): string {
  const groups = (state.groupsByWorktree[worktreeId] ?? []).map(
    (group) => `${group.id}:${group.activeTabId ?? ''}`
  )
  return `${state.activeGroupIdByWorktree[worktreeId] ?? ''}|${groups.join(',')}`
}

/** Store patch selecting a frame-drawn tab (and optional terminal pane leaf) via existing selection helpers. */
export function buildFrameDrawnTabSelectionPatch(
  state: FrameDrawnFollowSelectionState,
  worktreeId: string,
  tab: Tab,
  leafId?: string
): Partial<FrameDrawnFollowSelectionState> {
  const existingGroups = state.groupsByWorktree[worktreeId] ?? []
  const targetGroup =
    existingGroups.find((group) => group.id === tab.groupId) ??
    existingGroups.find((group) => group.tabOrder.includes(tab.id)) ??
    null
  if (!targetGroup) {
    return {}
  }
  const targetTab = tab.groupId === targetGroup.id ? tab : { ...tab, groupId: targetGroup.id }
  const selected = tabActivationPatch(
    state,
    targetTab,
    worktreeId,
    { preservePreview: true, recordFocus: false },
    false
  )
  let layoutPatch: Pick<Partial<AppState>, 'terminalLayoutsByTabId'> = {}
  if (targetTab.contentType === 'terminal' && leafId) {
    const currentLayout = state.terminalLayoutsByTabId[targetTab.entityId]
    if (
      currentLayout &&
      currentLayout.activeLeafId !== leafId &&
      collectLeafIds(currentLayout.root).includes(leafId)
    ) {
      const nextLayout: TerminalLayoutSnapshot = { ...currentLayout, activeLeafId: leafId }
      layoutPatch = terminalLayoutsPatch(
        state,
        replaceRecordEntries(state.terminalLayoutsByTabId, [[targetTab.entityId, nextLayout]])
      )
    }
  }
  const withGroup: FrameDrawnFollowSelectionState = { ...state, ...selected, ...layoutPatch }
  const surface = ownsGlobalSelection(state, worktreeId)
    ? buildActiveSurfacePatch(withGroup, worktreeId, targetGroup.id)
    : buildWorktreeActiveSurfacePatch(withGroup, worktreeId, targetGroup.id)
  const patch: Partial<FrameDrawnFollowSelectionState> = { ...layoutPatch }
  for (const [key, value] of [...Object.entries(selected), ...Object.entries(surface)]) {
    if (Object.getOwnPropertyDescriptor(state, key)?.value !== value) {
      Object.assign(patch, { [key]: value })
    }
  }
  return patch
}

function frameDrawnFollowedTabSelectionPatch(
  state: AppState,
  selection: FrameDrawnFollowedTabSelection
): Partial<AppState> {
  const tab = state.unifiedTabsByWorktree[selection.worktreeId]?.find(
    (entry) => entry.id === selection.tabId
  )
  return tab
    ? buildFrameDrawnTabSelectionPatch(state, selection.worktreeId, tab, selection.leafId)
    : {}
}

export function withPendingFrameDrawnFollowSelections(
  before: AppState,
  patch: Partial<AppState>,
  rebuiltWorkspaces: readonly string[],
  now = Date.now()
): { patch: Partial<AppState>; taken: FrameDrawnFollowedTabSelection[] } {
  if (rebuiltWorkspaces.length === 0) {
    return { patch, taken: [] }
  }
  let next: Partial<AppState> = patch
  const taken: FrameDrawnFollowedTabSelection[] = []
  for (const worktreeId of rebuiltWorkspaces) {
    const intent = peekPendingFrameDrawnFollow(worktreeId)
    if (!intent) {
      continue
    }
    if (now - intent.recordedAt > FRAME_DRAWN_FOLLOW_INTENT_TTL_MS) {
      clearPendingFrameDrawnFollow(worktreeId)
      continue
    }
    if (workspaceSelectionKey(before, worktreeId) !== intent.selection) {
      clearPendingFrameDrawnFollow(worktreeId)
      continue
    }
    const candidateState: AppState = { ...before, ...next }
    const tab = resolveFrameDrawnFollowTab(
      candidateState,
      worktreeId,
      intent.environmentId,
      intent.target
    )
    if (!tab) {
      continue
    }
    clearPendingFrameDrawnFollow(worktreeId)
    const selection: FrameDrawnFollowedTabSelection = {
      worktreeId,
      tabId: tab.id,
      ...(intent.target.kind === 'terminal' && intent.target.leafId
        ? { leafId: intent.target.leafId }
        : {})
    }
    const selected = frameDrawnFollowedTabSelectionPatch(candidateState, selection)
    if (Object.keys(selected).length > 0) {
      taken.push(selection)
      next = { ...next, ...selected }
    }
  }
  return { patch: next, taken }
}

export function withFrameDrawnFollowedTabsSelected(
  state: AppState,
  taken: readonly FrameDrawnFollowedTabSelection[]
): AppState {
  return taken.reduce<AppState>(
    (next, selection) => ({ ...next, ...frameDrawnFollowedTabSelectionPatch(next, selection) }),
    state
  )
}
