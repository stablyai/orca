import { buildLinearWorkspaceSource } from '../../../../shared/new-workspace/workspace-source'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { getHeaderCreateWorkspaceTarget } from '@/lib/workspace/creation/header-create-workspace-target'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import {
  buildProjectWindowComposerModalData,
  buildWorkspaceWindowComposerModalData
} from '@/lib/workspace/creation/project-window-create-target'
import type { WorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import { requestStartPageProjectShortcut } from '@/lib/workspace/creation/start-page-project-shortcut'
import { getLinearIssueWorkspaceName } from '../../../../shared/workspace/naming/workspace-name'
import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import { isUnsavedDraftDialogOpen } from '@/lib/overlay-interaction/outside-dismiss-guard'
import {
  isModalBackdropShown,
  isModalShownAboveDefaultLayer
} from '@/lib/overlay-interaction/visible-overlay'
import { useAppStore } from '@/store'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { selectStartPageShown, shownStartPage } from '@/store/slices/ui/start-page-state'
import { startsNewWorkspaceByDefault } from '#shared/settings/unified-sidebar-view'
import type { AppState } from '@/store/types'

type NewWorkspaceShortcutSeed = {
  initialRepoId?: string
  initialWorkspaceTarget?: WorkspaceCreationTargetHint
  initialProjectGroupId?: string
}

type NewWorkspaceShortcutModalData = NewWorkspaceShortcutSeed & {
  telemetrySource: 'shortcut'
  startsWorkspace?: boolean
  startInChat?: boolean
  reopenAnyDraft?: boolean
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
      | 'settings'
    >
  >

export function buildNewWorkspaceShortcutModalData(
  state: NewWorkspaceShortcutState,
  startInChat = false,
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
        activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId
      },
      'shortcut'
    )
  const seedData = {
    ...scopedWindowSeed,
    ...(!scopedWindowSeed && startInChat ? { startInChat: true } : {}),
    ...seed,
    telemetrySource: 'shortcut' as const
  }
  const startsWorkspace =
    !scopedWindowSeed &&
    !seed &&
    !startInChat &&
    startsNewWorkspaceByDefault(state.settings ?? null)
  const linearIssue =
    state.activeView === 'tasks' ? (state.taskPageData.openLinearIssue ?? null) : null
  if (!linearIssue) {
    return startsWorkspace ? { ...seedData, startsWorkspace: true, reopenAnyDraft: true } : seedData
  }

  return {
    ...seedData,
    prefilledName: getLinearIssueWorkspaceName(linearIssue),
    // Cmd+N from a Linear issue mirrors its Start-workspace action with source context.
    linkedWorkItem: buildLinearWorkspaceSource(linearIssue)
  }
}

export function openNewWorkspaceFromShortcut(
  state: Pick<
    AppState,
    | 'activeModal'
    | 'activeView'
    | 'taskPageData'
    | 'openModal'
    | 'closeModal'
    | 'startPages'
    | 'showStartPage'
  > &
    NewWorkspaceShortcutState &
    ShortcutSeedState,
  startInChat = false,
  focused: { workspaceId: string; hostIdentity: string } | null
): void {
  if (state.activeModal === 'new-workspace-composer') {
    return
  }
  if (isModalShownAboveDefaultLayer() || isUnsavedDraftDialogOpen()) {
    return
  }
  const page = selectStartPageShown(state) ? shownStartPage(state.startPages) : undefined
  if (page && !page.handingOver) {
    if (state.activeModal !== 'none') {
      state.closeModal()
    } else if (
      !isModalBackdropShown() &&
      requestStartPageProjectShortcut(page, startInChat ? 'chat' : 'search')
    ) {
      return
    }
    state.showStartPage(page.id)
    return
  }
  if (state.settings?.experimentalUnifiedSidebar !== true) {
    state.openModal(
      'new-workspace-composer',
      buildNewWorkspaceShortcutModalData(state, startInChat, resolveShortcutSeed(state, focused))
    )
    return
  }
  // The start page replaces the view, which would drop what a view's own dialog holds unsaved.
  if (state.activeView !== 'terminal' && state.activeModal === 'none' && isModalBackdropShown()) {
    return
  }
  void leaveSettingsThen(
    () => useAppStore.getState().activeView === 'settings',
    () => {
      const current = useAppStore.getState()
      current.openModal(
        'new-workspace-composer',
        buildNewWorkspaceShortcutModalData(
          current,
          startInChat,
          resolveShortcutSeed(current, focused)
        )
      )
    }
  )
}
