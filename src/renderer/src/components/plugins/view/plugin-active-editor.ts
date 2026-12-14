import type { Worktree } from '../../../../../shared/worktree/types'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { isExecutionHostAliasForWorktree } from '@/lib/workspace/ownership/worktree-execution-host-alias'
import {
  hasOpenFileExecutionHostEvidence,
  isOpenFileOwnedByWorktree
} from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { relativePathInsideRoot } from '../../../../../shared/file-access/cross-platform-path'
import { isPluginRepositoryPath } from '../../../../../shared/plugins/installation/plugin-path-safety'
import type { PluginEditorSnapshot } from '../../../../../shared/plugins/view/plugin-view-protocol'
import { getActiveSidebarWorkspaceId } from '../../../../../shared/workspace/identity/workspace-scope'

export function focusedEditorWorkspace(state: AppState) {
  const worktreeId = getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
  return worktreeId
    ? findKnownWorktreeById(state, worktreeId, state.activeWorkspaceExecutionHostId ?? undefined)
    : undefined
}

export function workspaceEditorPath(file: OpenFile, workspace: Worktree): string | null {
  if (
    file.mode !== 'edit' ||
    file.worktreeId !== workspace.id ||
    (hasOpenFileExecutionHostEvidence(file) && !isOpenFileOwnedByWorktree(file, workspace)) ||
    file.isUntitled ||
    file.externalSshTargetId ||
    file.terminalArtifactGrantId
  ) {
    return null
  }
  // Outside files can have a harmless-looking relativePath for display.
  const path = relativePathInsideRoot(workspace.path, file.filePath)
  return path && path.length <= 4096 && isPluginRepositoryPath(path) ? path : null
}

export function pluginEditorSnapshot(state: AppState): PluginEditorSnapshot | null {
  if (state.activeView !== 'terminal') {
    return null
  }
  const workspace = focusedEditorWorkspace(state)
  if (!workspace?.path) {
    return null
  }
  const tab = selectActiveTabForWorktree(state, workspace.id)
  if (!tab || tab.contentType !== 'editor') {
    return null
  }
  if (tab.executionHostId && !isExecutionHostAliasForWorktree(tab.executionHostId, workspace)) {
    return null
  }
  const file = state.openFiles.find((entry) => entry.id === tab.entityId)
  if (!file) {
    return null
  }
  const path = workspaceEditorPath(file, workspace)
  if (!path) {
    return null
  }
  return {
    worktreeId: workspace.id,
    root: workspace.path,
    tabId: tab.id,
    editor: {
      path,
      ...(file.language && file.language.length <= 128 ? { languageId: file.language } : {}),
      dirty: file.isDirty
    }
  }
}

export const PLUGIN_EDITOR_INPUTS = [
  'activeView',
  'activeWorkspaceKey',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'activeGroupIdByWorktree',
  'groupsByWorktree',
  'unifiedTabsByWorktree',
  'openFiles',
  'worktreesByRepo',
  'detectedWorktreesByRepo',
  'folderWorkspaces',
  'projectGroups',
  'repos',
  'floatingWorkspacePath',
  'settings'
] as const satisfies readonly (keyof AppState)[]
