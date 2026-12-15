import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { isLocalWindowsDesktopClient } from '@/app-shell/chrome/desktop-window-chrome'
import type { ExecutionHostOwnerRow } from '../../../../../../shared/execution-host/worktree-execution-host-resolution'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import type { LocalFileAccess } from '../../../../../../shared/file-access/local-file-access'
import {
  isLocalExecutionHost,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { resolveQualifiedWorktreeExecutionOwner } from '@/lib/workspace/ownership/qualified-worktree-execution-owner'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { resolveQualifiedIndexedFolderWorkspace } from '@/store/folder-workspaces/folder-workspace-record-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

type WatchTargetRowState = Pick<
  AppState,
  'worktreesByRepo' | 'repos' | 'folderWorkspaces' | 'projectGroups'
>

export type EditorExternalWatchTargetRows = {
  worktree: AppState['worktreesByRepo'][string][number] | undefined
  repo: ExecutionHostOwnerRow | undefined
  folderWorkspace: AppState['folderWorkspaces'][number] | undefined
  projectGroup: AppState['projectGroups'][number] | undefined
  connectionId: string | null | undefined
}

/** The catalog rows for one watch consumer, taken from the row on that consumer's own execution host. */
export function resolveEditorExternalWatchTargetRows(
  state: WatchTargetRowState,
  worktreeId: string,
  hostId: ExecutionHostId | null
): EditorExternalWatchTargetRows | null {
  const worktreeOwner = resolveQualifiedWorktreeExecutionOwner(
    selectWorktreesByRepo(state),
    state.repos,
    worktreeId,
    hostId
  )
  const worktree = worktreeOwner?.worktree
  const workspaceScope = parseWorkspaceKey(worktreeId)
  const qualifiedFolder =
    workspaceScope?.type === 'folder'
      ? resolveQualifiedIndexedFolderWorkspace(
          state,
          workspaceScope.folderWorkspaceId,
          hostId ?? undefined
        )
      : null
  const selectedFolder = qualifiedFolder?.kind === 'selected' ? qualifiedFolder.value : null
  const folderWorkspace = selectedFolder?.workspace
  if (!worktree && !folderWorkspace) {
    return null
  }
  const repo = worktreeOwner?.kind === 'resolved' ? (worktreeOwner.owner ?? undefined) : undefined
  const folderHost = parseExecutionHostId(
    selectedFolder?.hostId ?? folderWorkspace?.executionHostId
  )
  const projectGroup = folderWorkspace
    ? state.projectGroups.find(
        (group) =>
          group.id === folderWorkspace.projectGroupId &&
          parseExecutionHostId(group.executionHostId)?.id === folderHost?.id
      )
    : undefined
  const connectionId = selectedFolder
    ? selectedFolder.connectionId
    : worktreeOwner?.kind === 'resolved'
      ? worktreeOwner.connectionId
      : undefined
  return { worktree, repo, folderWorkspace, projectGroup, connectionId }
}

/** Only a proven-local Windows owner may match WSL alias paths for its watch root. */
export function canWatchLocalWindowsWslAliases(
  args: EditorExternalWatchTargetRows & {
    worktreePath: string
    runtimeEnvironmentId: string | null
  }
): boolean {
  if (
    args.runtimeEnvironmentId !== null ||
    args.connectionId !== null ||
    !isWindowsAbsolutePathLike(args.worktreePath)
  ) {
    return false
  }
  if (args.worktree) {
    return (
      !!args.repo &&
      !args.worktree.runtimeOwnerEnvironmentId?.trim() &&
      isLocalExecutionHost(args.worktree.hostId) &&
      isLocalExecutionHost(args.repo.executionHostId)
    )
  }
  return (
    !!args.folderWorkspace &&
    isLocalExecutionHost(args.folderWorkspace.executionHostId) &&
    isLocalExecutionHost(args.projectGroup?.executionHostId)
  )
}

export type EditorExternalWatchTarget = {
  worktreeId: string
  worktreePath: string
  connectionId: string | undefined
  runtimeEnvironmentId: string | null
  allowLocalWindowsWslAliases?: true
  documentPath?: string
  access?: LocalFileAccess
}

export type EditorExternalWatchTargetState = Pick<
  AppState,
  | 'openFiles'
  | 'worktreesByRepo'
  | 'repos'
  | 'activeWorktreeId'
  | 'settings'
  | 'rightSidebarOpen'
  | 'rightSidebarTab'
  | 'rightSidebarExplorerView'
  | 'gitStatusHugeByWorktree'
  | 'sshConnectionStates'
  | 'folderWorkspaces'
  | 'projectGroups'
  | 'activeView'
  | 'activePendingCreationId'
  | 'pendingWorktreeCreations'
> &
  Partial<
    Pick<
      AppState,
      | 'activeWorkspaceExecutionHostId'
      | 'rightSidebarEffectiveTab'
      | 'lastVisitedAtByWorktreeId'
      | 'fileSearchStateByWorktree'
      | 'groupsByWorktree'
      | 'unifiedTabsByWorktree'
      | 'floatingWorkspacePanelOpen'
      | 'floatingWorkspaceEnabledForWindow'
    >
  >

export function getEditorExternalWatchTargetKey(target: EditorExternalWatchTarget): string {
  // Include connectionId so hydrated SSH metadata replaces temporary local placeholder watch.
  if (target.documentPath) {
    return `${target.worktreeId}::doc::${normalizeRuntimePathForComparison(target.documentPath)}::${target.access?.kind ?? ''}`
  }
  return `${target.worktreeId}::${target.worktreePath}::${target.connectionId ?? 'local'}::${target.runtimeEnvironmentId ?? 'client'}::${target.allowLocalWindowsWslAliases === true ? 'wsl-aliases' : 'literal'}`
}

export function getOpenFileRuntimeOwner(
  file: Pick<OpenFile, 'runtimeEnvironmentId'>
): string | null {
  return file.runtimeEnvironmentId?.trim() || null
}

export function getLocalWindowsWslAliasOption(
  target: Pick<EditorExternalWatchTarget, 'allowLocalWindowsWslAliases'>
): Pick<EditorExternalWatchTarget, 'allowLocalWindowsWslAliases'> {
  return isLocalWindowsDesktopClient() && target.allowLocalWindowsWslAliases === true
    ? { allowLocalWindowsWslAliases: true }
    : {}
}

/** The host an open file was opened on; never the current selection, which may name another host's same-id workspace. */
export function getOpenFileWatchConsumer(
  file: Pick<OpenFile, 'externalSshTargetId' | 'operationProvenance' | 'runtimeEnvironmentId'>
): { owner: string | null; hostId: ExecutionHostId | null } {
  const owner = getOpenFileRuntimeOwner(file)
  const capturedHostId = file.operationProvenance?.generation.route.executionHostId
  return {
    owner,
    hostId:
      capturedHostId ??
      (file.externalSshTargetId
        ? toSshExecutionHostId(file.externalSshTargetId)
        : owner
          ? toRuntimeExecutionHostId(owner)
          : null)
  }
}
