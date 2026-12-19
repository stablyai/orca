import { buildLinearWorkspaceSource } from '../../../../shared/new-workspace/workspace-source'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { getHeaderCreateWorkspaceTarget } from '@/components/sidebar/worktree-list/rows/header-create-workspace-target'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import {
  buildProjectWindowComposerModalData,
  buildWorkspaceWindowComposerModalData
} from '@/lib/workspace/creation/project-window-create-target'
import type { WorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import { getLinearIssueWorkspaceName } from '../../../../shared/workspace/naming/workspace-name'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../store/types'

type NewWorkspaceShortcutSeed = {
  initialRepoId?: string
  initialWorkspaceTarget?: WorkspaceCreationTargetHint
  initialProjectGroupId?: string
}

type NewWorkspaceShortcutModalData = NewWorkspaceShortcutSeed & {
  telemetrySource: 'shortcut'
  initialRepoId?: string
  initialProjectGroupId?: string
  initialWorkspaceTarget?: WorkspaceCreationTargetHint
  lockProject?: boolean
  prefilledName?: string
  linkedWorkItem?: LinkedWorkItemSummary
}

type ShortcutSeedState = Pick<
  AppState,
  'repos' | 'projectHostSetups' | 'worktreesByRepo' | 'folderWorkspaces'
>

/** The focused sidebar row's create target, seeded the way the project header's + seeds it (#46995). */
function resolveShortcutSeed(
  state: ShortcutSeedState,
  focused: { workspaceId: string; hostIdentity: string } | null
): NewWorkspaceShortcutSeed | null {
  if (!focused) {
    return null
  }
  const scope = parseWorkspaceKey(focused.workspaceId)
  if (scope?.type === 'folder') {
    const folder = selectFolderWorkspaces(state).find(
      (entry) => entry.id === scope.folderWorkspaceId
    )
    return folder ? { initialProjectGroupId: folder.projectGroupId } : null
  }
  const rows = getIndexedWorktreesById(selectWorktreesByRepo(state), focused.workspaceId)
  const worktree = rows.find((row) => getWorktreeHostIdentity(row) === focused.hostIdentity)
  const repo = worktree
    ? (state.repos.find((candidate) =>
        repoMatchesHostIdentity(
          candidate,
          worktree.repoId,
          worktree.hostId ?? LOCAL_EXECUTION_HOST_ID
        )
      ) ?? null)
    : null
  // A row names one host's copy, so pin its host: the repo id alone can resolve to a twin on another host.
  return repo
    ? {
        initialRepoId: repo.id,
        ...getHeaderCreateWorkspaceTarget(repo, state.repos, state.projectHostSetups)
      }
    : null
}

type NewWorkspaceShortcutState = Pick<AppState, 'activeView' | 'taskPageData'> &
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

export function buildNewWorkspaceShortcutModalData(
  state: NewWorkspaceShortcutState,
  seed: NewWorkspaceShortcutSeed | null = null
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
  const seedData = {
    ...scopedWindowSeed,
    ...seed,
    telemetrySource: 'shortcut' as const
  }
  const linearIssue =
    state.activeView === 'tasks' ? (state.taskPageData.openLinearIssue ?? null) : null
  if (!linearIssue) {
    return seedData
  }

  return {
    ...seedData,
    prefilledName: getLinearIssueWorkspaceName(linearIssue),
    // Cmd+N from a Linear issue mirrors its Start-workspace action with source context.
    linkedWorkItem: buildLinearWorkspaceSource(linearIssue)
  }
}

export function openNewWorkspaceFromShortcut(
  state: Pick<AppState, 'activeModal' | 'openModal'> &
    NewWorkspaceShortcutState &
    ShortcutSeedState,
  focused: { workspaceId: string; hostIdentity: string } | null
): void {
  if (state.activeModal === 'new-workspace-composer') {
    return
  }
  state.openModal(
    'new-workspace-composer',
    buildNewWorkspaceShortcutModalData(state, resolveShortcutSeed(state, focused))
  )
}
