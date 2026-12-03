import { buildLinearWorkspaceSource } from '../../../../shared/new-workspace/workspace-source'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import { buildProjectWindowComposerModalData } from '@/lib/workspace/creation/project-window-create-target'
import type { WorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import { getLinearIssueWorkspaceName } from '../../../../shared/workspace/naming/workspace-name'
import type { AppState } from '../../store/types'

type NewWorkspaceShortcutModalData = {
  telemetrySource: 'shortcut'
  initialRepoId?: string
  initialWorkspaceTarget?: WorkspaceCreationTargetHint
  prefilledName?: string
  linkedWorkItem?: LinkedWorkItemSummary
}

export function buildNewWorkspaceShortcutModalData(
  state: Pick<AppState, 'activeView' | 'taskPageData'> &
    Partial<Pick<AppState, 'repos' | 'projectHostSetups'>>
): NewWorkspaceShortcutModalData {
  const projectWindowSeed = buildProjectWindowComposerModalData(
    {
      repos: state.repos ?? [],
      projectHostSetups: state.projectHostSetups ?? []
    },
    'shortcut'
  )
  const linearIssue =
    state.activeView === 'tasks' ? (state.taskPageData.openLinearIssue ?? null) : null
  if (!linearIssue) {
    return projectWindowSeed
      ? { ...projectWindowSeed, telemetrySource: 'shortcut' }
      : { telemetrySource: 'shortcut' }
  }

  return {
    ...(projectWindowSeed ? projectWindowSeed : undefined),
    telemetrySource: 'shortcut',
    prefilledName: getLinearIssueWorkspaceName(linearIssue),
    // Cmd+N from a Linear issue mirrors its Start-workspace action with source context.
    linkedWorkItem: buildLinearWorkspaceSource(linearIssue)
  }
}

export function openNewWorkspaceFromShortcut(
  state: Pick<AppState, 'activeModal' | 'activeView' | 'taskPageData' | 'openModal'> &
    Partial<Pick<AppState, 'repos' | 'projectHostSetups'>>
): void {
  if (state.activeModal === 'new-workspace-composer') {
    return
  }
  state.openModal('new-workspace-composer', buildNewWorkspaceShortcutModalData(state))
}
