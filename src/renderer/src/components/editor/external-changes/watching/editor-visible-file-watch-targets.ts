import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import {
  isLocalExecutionHost,
  isRepoOnCatalogHost
} from '../../../../../../shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { parentDirForWatchPath } from '@/components/right-sidebar/file-explorer/watching/file-explorer-watch-path'
import { editorTabFileAccess, isClientLocalReadOnlyTab } from '@/lib/files/access/local-file-access'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { isVirtualEditorFile } from '@/store/slices/editor/tabs/editor-tab-content-type'
import {
  editorPlacementIndex,
  openFileIndex
} from '@/store/slices/editor/tabs/workspace-editor-files'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { AppState } from '@/store/types'
import { isCoveredByRecursiveWatch } from './editor-external-watch-symlink-coverage'
import {
  getOpenFileWatchConsumer,
  type EditorExternalWatchTarget
} from './editor-external-watch-targets'
import {
  resolveEditorExternalWatchTargetRows,
  type EditorExternalWatchTargetRows
} from './editor-external-watch-target-rows'

/** The hook's subscription lists these same fields. */
export type VisibleFileWatchState = Pick<
  AppState,
  | 'openFiles'
  | 'worktreesByRepo'
  | 'repos'
  | 'folderWorkspaces'
  | 'projectGroups'
  | 'activeWorktreeId'
  | 'groupsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'settings'
  | 'floatingWorkspacePanelOpen'
  | 'floatingWorkspaceEnabledForWindow'
>

/** Whether a link watch already reports this tab's changes, so it needs no watch of its own. */
export type LinkWatchCoverage = (file: OpenFile) => boolean

/** One target per document, keyed by workspace, path and access so each keeps its own reads. */
export function getVisibleFileWatchKey(target: EditorExternalWatchTarget): string {
  return JSON.stringify([
    target.worktreeId,
    normalizeRuntimePathForComparison(target.documentPath ?? target.worktreePath),
    target.access?.kind ?? ''
  ])
}

const isLocalHost = (hostId?: string | null): boolean => !hostId || isLocalExecutionHost(hostId)

function localOwnerRoot(rows: EditorExternalWatchTargetRows | null): string | null {
  if (!rows || rows.connectionId !== null) {
    return null
  }
  const { worktree, repo, folderWorkspace, projectGroup } = rows
  if (worktree) {
    return repo &&
      isRepoOnCatalogHost(repo) &&
      !worktree.runtimeOwnerEnvironmentId?.trim() &&
      isLocalHost(worktree.hostId)
      ? worktree.path
      : null
  }
  const groupIsLocal =
    !projectGroup ||
    (!projectGroup.connectionId?.trim() && isLocalHost(projectGroup.executionHostId))
  return folderWorkspace &&
    !folderWorkspace.connectionId?.trim() &&
    isLocalHost(folderWorkspace.executionHostId) &&
    groupIsLocal
    ? folderWorkspace.folderPath
    : null
}

/** A local file the workspace watch does not report on: outside its root, floating, or below a skipped folder. */
function uncoveredFileTarget(
  state: VisibleFileWatchState,
  file: OpenFile,
  isLinkWatched: LinkWatchCoverage
): EditorExternalWatchTarget | null {
  if (
    (file.mode !== 'edit' && file.mode !== 'markdown-preview') ||
    isVirtualEditorFile(file) ||
    file.isUntitled ||
    file.liveTail === true ||
    file.externalSshTargetId?.trim()
  ) {
    return null
  }
  const readOnlyLocal = isClientLocalReadOnlyTab(file)
  const consumer = getOpenFileWatchConsumer(file)
  if (!readOnlyLocal && (consumer.owner !== null || !isLocalHost(consumer.hostId))) {
    return null
  }
  if (file.worktreeId !== FLOATING_TERMINAL_WORKTREE_ID) {
    const root = localOwnerRoot(
      resolveEditorExternalWatchTargetRows(state, file.worktreeId, consumer.hostId)
    )
    if (root === null ? !readOnlyLocal : isCoveredByRecursiveWatch(file.filePath, root)) {
      return null
    }
  }
  if (isLinkWatched(file)) {
    return null
  }
  const access = editorTabFileAccess(state, file)
  return {
    worktreeId: file.worktreeId,
    worktreePath: parentDirForWatchPath(file.filePath),
    connectionId: undefined,
    runtimeEnvironmentId: null,
    documentPath: file.filePath,
    ...(access ? { access } : {})
  }
}

let cachedInputs: readonly unknown[] = []
let cachedTargets: ReadonlyMap<string, EditorExternalWatchTarget> = new Map()

/** Files on screen in this window (each group's active tab in the active workspace and the floating panel) that need their own watch. */
export function selectVisibleFileWatchTargets(
  state: VisibleFileWatchState,
  isLinkWatched: LinkWatchCoverage,
  linkCoverageVersion: number
): ReadonlyMap<string, EditorExternalWatchTarget> {
  const floatingVisible = selectFloatingWorkspacePanelVisible(state)
  const workspaceIds = [
    ...(state.activeWorktreeId ? [state.activeWorktreeId] : []),
    ...(floatingVisible ? [FLOATING_TERMINAL_WORKTREE_ID] : [])
  ]
  const inputs = [
    isLinkWatched,
    state.settings,
    state.openFiles,
    selectWorktreesByRepo(state),
    state.repos,
    selectFolderWorkspaces(state),
    state.projectGroups,
    linkCoverageVersion,
    ...workspaceIds.flatMap((id) => [
      id,
      state.groupsByWorktree[id],
      state.unifiedTabsByWorktree[id]
    ])
  ]
  if (inputs.length === cachedInputs.length && inputs.every((v, i) => v === cachedInputs[i])) {
    return cachedTargets
  }
  cachedInputs = inputs
  // Why indexes: a tab switch re-selects, and its cost must follow the tabs on screen, not every open file.
  const tabsById = editorPlacementIndex(state.unifiedTabsByWorktree).tabById
  const filesById = openFileIndex(state.openFiles)
  const next = new Map<string, EditorExternalWatchTarget>()
  for (const group of workspaceIds.flatMap((id) => state.groupsByWorktree[id] ?? [])) {
    const tab = group.activeTabId ? tabsById.get(group.activeTabId) : undefined
    const file = tab ? filesById.get(tab.entityId) : undefined
    const target = file ? uncoveredFileTarget(state, file, isLinkWatched) : null
    if (target) {
      next.set(getVisibleFileWatchKey(target), target)
    }
  }
  if (next.size !== cachedTargets.size || [...next.keys()].some((key) => !cachedTargets.has(key))) {
    cachedTargets = next
  }
  return cachedTargets
}
