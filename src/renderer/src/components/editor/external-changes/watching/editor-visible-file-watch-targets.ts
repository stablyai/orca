import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import {
  isLocalExecutionHost,
  isRepoOnCatalogHost
} from '../../../../../../shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { parentDirForWatchPath } from '@/components/right-sidebar/file-explorer/watching/file-explorer-watch-path'
import { editorTabFileAccess, isClientLocalReadOnlyTab } from '@/lib/files/access/local-file-access'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { isVirtualEditorFile } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { AppState } from '@/store/types'
import { findRuntimeWorkspaceFileRoute } from '@/lib/files/access/runtime-workspace-file-route'
import { chatScratchFileAddress } from '@/runtime/files/addressing/runtime-chat-scratch-file-address'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { HostFileHolder } from './editor-host-file-watch'
import { isCoveredByRecursiveWatch } from './editor-external-watch-symlink-coverage'
import {
  getOpenFileWatchConsumer,
  type EditorExternalWatchTarget
} from './editor-external-watch-targets'
import {
  resolveEditorExternalWatchTargetRows,
  type EditorExternalWatchTargetRows
} from './editor-external-watch-target-rows'

/** The hook subscribes to these same fields: the layout on screen plus every field owner resolution reads. */
export type VisibleFileWatchState = Pick<
  AppState,
  | (typeof workspaceOwnerKeys)[number]
  | 'openFiles'
  | 'groupsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'floatingWorkspacePanelOpen'
  | 'floatingWorkspaceEnabledForWindow'
>

/** A shown file watched on its own, with the tab record a catch-up compares against. */
export type VisibleFileWatchTarget = EditorExternalWatchTarget & {
  documentPath: string
  fileId: string
  /** Set for a file on a paired host: the workspace whose watch reports it. */
  holder?: HostFileHolder
}

/** Whether a link watch already reports this tab's changes, so it needs no watch of its own. */
export type LinkWatchCoverage = (file: OpenFile) => boolean

/** One target per document, keyed by workspace, path and access so each keeps its own reads. */
export function getVisibleFileWatchKey(target: VisibleFileWatchTarget): string {
  return JSON.stringify([
    target.worktreeId,
    normalizeRuntimePathForComparison(target.documentPath),
    target.access?.kind ?? '',
    ...(target.holder
      ? [target.runtimeEnvironmentId, target.holder.worktreeId, target.holder.worktreePath]
      : [])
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

/** A paired host's file held by another workspace than the tab's, whose watch never matches the tab. */
function hostFileTarget(
  state: VisibleFileWatchState,
  file: OpenFile,
  runtimeEnvironmentId: string
): VisibleFileWatchTarget | null {
  if (file.relativePath !== file.filePath || chatScratchFileAddress(file.filePath)) {
    return null
  }
  const route = findRuntimeWorkspaceFileRoute(state, runtimeEnvironmentId, file.filePath)
  if (!route || route.worktreeId === file.worktreeId) {
    return null
  }
  const rootOf = (worktreeId: string): string | undefined => {
    const rows = resolveEditorExternalWatchTargetRows(state, worktreeId, route.executionHostId)
    return rows?.worktree?.path ?? rows?.folderWorkspace?.folderPath
  }
  const holderRoot = rootOf(route.worktreeId)
  const ownRoot = rootOf(file.worktreeId)
  if (!holderRoot || (ownRoot && isCoveredByRecursiveWatch(file.filePath, ownRoot))) {
    return null
  }
  return {
    worktreeId: file.worktreeId,
    worktreePath: parentDirForWatchPath(file.filePath),
    connectionId: undefined,
    runtimeEnvironmentId,
    documentPath: file.filePath,
    fileId: file.id,
    holder: {
      worktreeId: route.worktreeId,
      worktreePath: holderRoot,
      connectionId: undefined,
      runtimeEnvironmentId
    }
  }
}

/** A shown file the workspace watch does not report on: outside its root, floating, or below a skipped folder. */
function uncoveredFileTarget(
  state: VisibleFileWatchState,
  file: OpenFile,
  isLinkWatched: LinkWatchCoverage
): VisibleFileWatchTarget | null {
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
  if (consumer.owner !== null) {
    return hostFileTarget(state, file, consumer.owner)
  }
  if (!readOnlyLocal && !isLocalHost(consumer.hostId)) {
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
    fileId: file.id,
    ...(access ? { access } : {})
  }
}

let cachedInputs: readonly unknown[] = []
let cachedTargets: ReadonlyMap<string, VisibleFileWatchTarget> = new Map()

/** Files on screen in this window (each group's active tab in the active workspace and the floating panel) that need their own watch. */
export function selectVisibleFileWatchTargets(
  state: VisibleFileWatchState,
  isLinkWatched: LinkWatchCoverage,
  linkCoverageVersion: number
): ReadonlyMap<string, VisibleFileWatchTarget> {
  const floatingVisible = selectFloatingWorkspacePanelVisible(state)
  const workspaceIds = [
    ...(state.activeWorktreeId ? [state.activeWorktreeId] : []),
    ...(floatingVisible ? [FLOATING_TERMINAL_WORKTREE_ID] : [])
  ]
  const inputs = [
    isLinkWatched,
    state.openFiles,
    // Why every owner field: which host a tab's workspace lives on decides its target and its access.
    ...workspaceOwnerKeys.map((key) => state[key]),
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
  // Why shown rows only: a tab switch re-selects, and its cost must follow the tabs on screen, not every open tab or file.
  const filesById = openFileIndex(state.openFiles)
  const next = new Map<string, VisibleFileWatchTarget>()
  for (const id of workspaceIds) {
    const rows = state.unifiedTabsByWorktree[id] ?? []
    for (const group of state.groupsByWorktree[id] ?? []) {
      const tab = group.activeTabId ? rows.find((row) => row.id === group.activeTabId) : undefined
      const file = tab ? filesById.get(tab.entityId) : undefined
      const target = file ? uncoveredFileTarget(state, file, isLinkWatched) : null
      if (target) {
        next.set(getVisibleFileWatchKey(target), target)
      }
    }
  }
  if (
    next.size !== cachedTargets.size ||
    [...next].some(([key, target]) => cachedTargets.get(key)?.fileId !== target.fileId)
  ) {
    cachedTargets = next
  }
  return cachedTargets
}
