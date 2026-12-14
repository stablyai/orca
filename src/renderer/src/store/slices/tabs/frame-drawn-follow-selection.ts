// Consume pending paired-server `navigationIntent: 'follow'` intents when a layout frame draws the target tab.

import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  clearPendingFrameDrawnFollow,
  FRAME_DRAWN_FOLLOW_INTENT_TTL_MS,
  peekPendingFrameDrawnFollow,
  resolveFrameDrawnFollowTab
} from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-follow-intent'
import { replaceRecordEntries } from '../../record-transitions/keyed-record-transitions'
import type { AppState } from '../../types'
import { ownsGlobalSelection } from '../../workspaces/selection/global-selection-owner'
import { endsPreviewHere } from './preview-tab-promotion'
import { tabActivationPatch } from './tabs-focus-actions'
import { buildActiveSurfacePatch, buildWorktreeActiveSurfacePatch } from './tabs-surface'

export type FrameDrawnFollowedTabSelection = {
  worktreeId: string
  tabId: string
  leafId?: string
}

function workspaceSelectionKey(
  state: Pick<AppState, 'activeGroupIdByWorktree' | 'groupsByWorktree'>,
  worktreeId: string
): string {
  const groups = (state.groupsByWorktree[worktreeId] ?? []).map(
    (group) => `${group.id}:${group.activeTabId ?? ''}`
  )
  return `${state.activeGroupIdByWorktree[worktreeId] ?? ''}|${groups.join(',')}`
}

function frameDrawnFollowedTabSelectionPatch(
  state: AppState,
  selection: FrameDrawnFollowedTabSelection
): Partial<AppState> {
  const { worktreeId, tabId, leafId } = selection
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
  if (!tab) {
    return {}
  }
  const selected = tabActivationPatch(
    state,
    tab,
    worktreeId,
    { preservePreview: true, recordFocus: false },
    endsPreviewHere(state, worktreeId)
  )
  let terminalLayoutPatch: Partial<AppState> = {}
  if (tab.contentType === 'terminal' && leafId) {
    const currentLayout = state.terminalLayoutsByTabId[tab.entityId]
    if (
      currentLayout &&
      currentLayout.activeLeafId !== leafId &&
      collectLeafIds(currentLayout.root).includes(leafId)
    ) {
      const nextLayout: TerminalLayoutSnapshot = { ...currentLayout, activeLeafId: leafId }
      terminalLayoutPatch = {
        terminalLayoutsByTabId: replaceRecordEntries(state.terminalLayoutsByTabId, [
          [tab.entityId, nextLayout]
        ])
      }
    }
  }
  const withGroup: AppState = { ...state, ...selected, ...terminalLayoutPatch }
  return {
    ...selected,
    ...terminalLayoutPatch,
    ...(ownsGlobalSelection(state, worktreeId)
      ? buildActiveSurfacePatch(withGroup, worktreeId, tab.groupId)
      : buildWorktreeActiveSurfacePatch(withGroup, worktreeId, tab.groupId))
  }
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
