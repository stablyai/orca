import { buildLinearWorkspaceSource } from '../../../../shared/new-workspace/workspace-source'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import {
  buildProjectWindowComposerModalData,
  buildWorkspaceWindowComposerModalData
} from '@/lib/workspace/creation/project-window-create-target'
import type { WorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import { getLinearIssueWorkspaceName } from '../../../../shared/workspace/naming/workspace-name'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { worktreeOwnerIdentity } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import type { Worktree } from '../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { AppState } from '../../store/types'

// A runtime and a direct SSH checkout can share both the worktree ID and the physical host.
export function resolveSelectedChildWorktreeParent(
  copies: readonly Worktree[] | undefined,
  selectedOwner: string | undefined,
  selectedHostKey?: string
): Worktree | null {
  const matches = copies?.filter((row) =>
    selectedOwner !== undefined
      ? worktreeOwnerIdentity(row) === selectedOwner
      : getWorktreeHostIdentity(row) === selectedHostKey
  )
  return matches?.length === 1 ? matches[0] : null
}

type NewWorkspaceShortcutModalData = {
  telemetrySource: 'shortcut'
  initialRepoId?: string
  initialProjectGroupId?: string
  initialWorkspaceTarget?: WorkspaceCreationTargetHint
  lockProject?: boolean
  prefilledName?: string
  linkedWorkItem?: LinkedWorkItemSummary
}

export function buildNewWorkspaceShortcutModalData(
  state: Pick<AppState, 'activeView' | 'taskPageData'> &
    Partial<
      Pick<
        AppState,
        | 'repos'
        | 'projectHostSetups'
        | 'folderWorkspaces'
        | 'activeWorkspaceKey'
        | 'activeWorktreeId'
        | 'activeWorkspaceExecutionHostId'
        | 'activeRepoId'
      >
    >
): NewWorkspaceShortcutModalData {
  const scopedWindowSeed =
    buildProjectWindowComposerModalData(
      {
        repos: state.repos ?? [],
        projectHostSetups: state.projectHostSetups ?? []
      },
      'shortcut'
    ) ??
    buildWorkspaceWindowComposerModalData(
      {
        repos: state.repos ?? [],
        projectHostSetups: state.projectHostSetups ?? [],
        folderWorkspaces: selectFolderWorkspaces(state),
        activeWorkspaceKey: state.activeWorkspaceKey,
        activeWorktreeId: state.activeWorktreeId,
        activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId,
        activeRepoId: state.activeRepoId
      },
      'shortcut'
    )
  const linearIssue =
    state.activeView === 'tasks' ? (state.taskPageData.openLinearIssue ?? null) : null
  if (!linearIssue) {
    return scopedWindowSeed
      ? { ...scopedWindowSeed, telemetrySource: 'shortcut' }
      : { telemetrySource: 'shortcut' }
  }

  return {
    ...(scopedWindowSeed ? scopedWindowSeed : undefined),
    telemetrySource: 'shortcut',
    prefilledName: getLinearIssueWorkspaceName(linearIssue),
    // Cmd+N from a Linear issue mirrors its Start-workspace action with source context.
    linkedWorkItem: buildLinearWorkspaceSource(linearIssue)
  }
}

export function openNewWorkspaceFromShortcut(
  state: Pick<AppState, 'activeModal' | 'activeView' | 'taskPageData' | 'openModal'> &
    Partial<
      Pick<
        AppState,
        | 'repos'
        | 'projectHostSetups'
        | 'folderWorkspaces'
        | 'activeWorkspaceKey'
        | 'activeWorktreeId'
        | 'activeWorkspaceExecutionHostId'
        | 'activeRepoId'
      >
    >
): void {
  if (state.activeModal === 'new-workspace-composer') {
    return
  }
  state.openModal('new-workspace-composer', buildNewWorkspaceShortcutModalData(state))
}
