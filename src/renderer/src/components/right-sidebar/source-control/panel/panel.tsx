import { memo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { SourceControlPanelReady } from './panel-ready'
import { TaskFolderHostPending } from './TaskFolderHostPending'
import { TaskFolderUnifiedSourceControl } from './TaskFolderUnifiedSourceControl'
import { useSourceControlPanelModel } from './use-panel-model'
import { useTaskFolderSourceControlRoute } from './use-task-folder-source-control-route'

export const SourceControlPanel = memo(function SourceControlPanel() {
  const t = useTranslate()
  useUiLanguageRevision()
  const model = useSourceControlPanelModel()
  const { activeRepo, activeWorktree, isFolder, worktreePath } = model
  const hasMultiRepoMembers =
    isFolder &&
    Boolean(activeWorktree?.taskFolderRoot) &&
    (activeWorktree?.taskFolderMembers?.some((member) => member.kind === 'git') ?? false)
  const taskFolder = useTaskFolderSourceControlRoute(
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
  if (isFolder) {
    if (taskFolder.route && activeWorktree.taskFolderRoot) {
      return (
        <div className="flex h-full flex-col overflow-auto scrollbar-sleek">
          <TaskFolderUnifiedSourceControl
            key={activeWorktree.id}
            route={taskFolder.route}
            taskFolderRoot={activeWorktree.taskFolderRoot}
            members={activeWorktree.taskFolderMembers ?? []}
            anchorCheckoutPath=""
            anchorContent={null}
          />
        </div>
      )
    }
    if (taskFolder.pending) {
      return (
        <TaskFolderHostPending worktreeId={activeWorktree.id} hostLabel={taskFolder.hostLabel} />
      )
    }
    return (
      <div className="flex items-center justify-center h-full text-xs text-muted-foreground px-4 text-center">
        {taskFolder.updateHostMessage ??
          t(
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
