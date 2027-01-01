import { buildLinearWorkspaceSource } from '../../../../shared/new-workspace/workspace-source'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import {
  buildProjectWindowComposerModalData,
  buildWorkspaceWindowComposerModalData
} from '@/lib/workspace/creation/project-window-create-target'
import { signalPageChosen } from '@/lib/workspace/activation/workspace-activation-signal'
import type { WorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import { isViewOnlyBotPageOpen } from '@/lib/view-only-bot-page'
import { requestStartPageProjectShortcut } from '@/lib/workspace/creation/start-page-project-shortcut'
import { getLinearIssueWorkspaceName } from '../../../../shared/workspace/naming/workspace-name'
import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import { isUnsavedDraftDialogOpen } from '@/lib/overlay-interaction/outside-dismiss-guard'
import {
  isModalBackdropShown,
  isModalShownAboveDefaultLayer
} from '@/lib/overlay-interaction/visible-overlay'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { selectStartPageShown, shownStartPage } from '@/store/slices/ui/start-page-state'
import { startsNewWorkspaceByDefault } from '#shared/settings/unified-sidebar-view'
import type { AppState } from '@/store/types'

type NewWorkspaceShortcutModalData = {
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
        | 'settings'
      >
    >,
  startInChat = false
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
  if (!scopedWindowSeed && startInChat) {
    return { telemetrySource: 'shortcut', startInChat: true }
  }
  const startsWorkspace = !scopedWindowSeed && startsNewWorkspaceByDefault(state.settings ?? null)
  const linearIssue =
    state.activeView === 'tasks' ? (state.taskPageData.openLinearIssue ?? null) : null
  if (!linearIssue) {
    return scopedWindowSeed
      ? { ...scopedWindowSeed, telemetrySource: 'shortcut' }
      : {
          telemetrySource: 'shortcut',
          ...(startsWorkspace ? { startsWorkspace: true, reopenAnyDraft: true } : {})
        }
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
    >,
  startInChat = false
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
      // Under a view-only bot's page, New first brings the start page back, as from Tasks.
      (startInChat || !isViewOnlyBotPageOpen()) &&
      requestStartPageProjectShortcut(page, startInChat ? 'chat' : 'search')
    ) {
      // The page can be under a view-only bot's page.
      signalPageChosen()
      return
    }
    state.showStartPage(page.id)
    return
  }
  if (state.settings?.experimentalUnifiedSidebar !== true) {
    state.openModal('new-workspace-composer', buildNewWorkspaceShortcutModalData(state))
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
        buildNewWorkspaceShortcutModalData(current, startInChat)
      )
    }
  )
}
