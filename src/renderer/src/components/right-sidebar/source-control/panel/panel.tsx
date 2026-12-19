import { useOriginalFolderProject } from '../../folder-workspaces/use-original-folder-project'
import { OriginalFolderOverview } from '../../folder-workspaces/OriginalFolderOverview'
import { memo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { PerforcePanel } from '../../perforce/perforce-panel'
import { usePerforceWorkspace } from '../../perforce/use-perforce-workspace'
import { usePerforceWorkspaceTarget } from '@/lib/perforce-workspace-target'
import { perforceWorkspaceKey } from '../../../../runtime/runtime-perforce-client'
import { SourceControlPanelReady } from './panel-ready'
import { TaskFolderUnifiedSourceControl } from './TaskFolderUnifiedSourceControl'
import { useSourceControlPanelModel } from './use-panel-model'
import { useTaskFolderSourceControlRoute } from './use-task-folder-source-control-route'

export const SourceControlPanel = memo(function SourceControlPanel() {
  const t = useTranslate()
  useUiLanguageRevision()
  const model = useSourceControlPanelModel()
  const { activeRepo, activeWorktree, activeConnectionId, isFolder, worktreePath } = model
  const perforceTarget = usePerforceWorkspaceTarget(
    activeWorktree?.id,
    worktreePath,
    activeConnectionId,
    activeWorktree?.hostId
  )
  const { isPerforce } = usePerforceWorkspace(perforceTarget, isFolder)
  const originalProject = useOriginalFolderProject(activeRepo, activeWorktree)
  const hasMultiRepoMembers =
    isFolder &&
    Boolean(activeWorktree?.taskFolderRoot) &&
    (activeWorktree?.taskFolderMembers?.some((member) => member.kind === 'git') ?? false)
  const taskFolderRoute = useTaskFolderSourceControlRoute(
    activeWorktree && hasMultiRepoMembers
      ? { worktreeId: activeWorktree.id, hostId: activeWorktree.hostId }
      : null
  )

  if (!activeWorktree || !activeRepo || !worktreePath) {
    return (
      <div className="flex items-center justify-center h-full text-xs text-muted-foreground px-4 text-center">
        {t(
          'auto.components.right.sidebar.SourceControl.c07b236287',
          'Select a workspace to view changes'
        )}
      </div>
    )
  }
  if (isPerforce && perforceTarget) {
    return (
      // Why key: the sidebar keeps panels alive across workspaces, and one workspace's files must
      // never sit under another's actions while the new status loads.
      <PerforcePanel
        key={perforceWorkspaceKey(perforceTarget)}
        worktreeId={activeWorktree.id}
        target={perforceTarget}
      />
    )
  }
  if (isFolder) {
    if (originalProject) {
      return (
        <OriginalFolderOverview
          key={activeWorktree.id}
          repo={activeRepo}
          project={originalProject}
        />
      )
    }
    if (taskFolderRoute && activeWorktree.taskFolderRoot) {
      return (
        <div className="flex h-full flex-col overflow-auto scrollbar-sleek">
          <TaskFolderUnifiedSourceControl
            key={`${activeWorktree.hostId}:${activeWorktree.id}:${activeWorktree.taskFolderId}`}
            taskFolderId={activeWorktree.taskFolderId}
            route={taskFolderRoute}
            taskFolderRoot={activeWorktree.taskFolderRoot}
            members={activeWorktree.taskFolderMembers ?? []}
            anchorCheckoutPath=""
            anchorContent={null}
          />
        </div>
      )
    }
    return (
      <div className="flex items-center justify-center h-full text-xs text-muted-foreground px-4 text-center">
        {t(
          'auto.components.right.sidebar.SourceControl.e131cd7128',
          'Source Control is only available for Git repositories'
        )}
      </div>
    )
  }

  return (
    <SourceControlPanelReady
      activeRepo={activeRepo}
      activeWorktree={activeWorktree}
      currentWorktreeId={activeWorktree.id}
      model={model}
      worktreePath={worktreePath}
    />
  )
})
