import { memo } from 'react'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { useOriginalFolderProject } from '../../folder-workspaces/use-original-folder-project'
import { OriginalFolderOverview } from '../../folder-workspaces/OriginalFolderOverview'
import { PerforcePanel } from '../../perforce/perforce-panel'
import { usePerforceWorkspace } from '../../perforce/use-perforce-workspace'
import { usePerforceWorkspaceTarget } from '@/lib/perforce-workspace-target'
import { perforceWorkspaceKey } from '../../../../runtime/runtime-perforce-client'
import { SourceControlPanelReady } from './panel-ready'
import { TaskFolderRepoSourceControl } from './task-folder-repo-source-control'
import { useSourceControlPanelModel } from './use-panel-model'
import { useSourceControlScope } from './worktree-scope'

function SourceControlSingleRepoPanel(): React.JSX.Element {
  const t = useTranslate()
  const model = useSourceControlPanelModel()
  const { activeRepo, activeWorktree, activeConnectionId, isFolder, worktreePath } = model
  const perforceTarget = usePerforceWorkspaceTarget(
    activeWorktree?.id,
    worktreePath,
    activeConnectionId,
    activeWorktree?.hostId
  )
  const { isPerforce } = usePerforceWorkspace(perforceTarget, isFolder)

  if (!activeWorktree || !activeRepo || !worktreePath) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-xs text-muted-foreground">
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
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-xs text-muted-foreground">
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
}

function SourceControlActiveWorkspacePanel(): React.JSX.Element {
  const activeWorktree = useActiveWorktree()
  const activeRepo = useRepoById(activeWorktree?.repoId ?? null)
  const originalProject = useOriginalFolderProject(activeRepo, activeWorktree)
  if (activeRepo && activeWorktree && originalProject) {
    return (
      <OriginalFolderOverview key={activeWorktree.id} repo={activeRepo} project={originalProject} />
    )
  }

  const panel = <SourceControlSingleRepoPanel />
  if (!activeRepo || !activeWorktree?.taskFolderRoot || !activeWorktree.path) {
    return panel
  }
  const members = activeWorktree.taskFolderMembers?.filter((member) => member.kind === 'git')
  const anchorPath = isFolderRepo(activeRepo) ? null : activeWorktree.path
  if (!members?.length || (anchorPath && members.length === 1)) {
    return panel
  }
  const taskKey = JSON.stringify([
    activeWorktree.runtimeOwnerEnvironmentId,
    activeWorktree.hostId ?? getRepoExecutionHostId(activeRepo),
    activeWorktree.id,
    activeWorktree.instanceId,
    activeWorktree.taskFolderId
  ])
  return (
    <TaskFolderRepoSourceControl
      key={taskKey}
      taskKey={taskKey}
      activeRepo={activeRepo}
      activeWorktree={activeWorktree}
      members={members}
      anchorPath={anchorPath}
    >
      {panel}
    </TaskFolderRepoSourceControl>
  )
}

export const SourceControlPanel = memo(function SourceControlPanel() {
  useUiLanguageRevision()
  const scoped = useSourceControlScope() !== null
  if (scoped) {
    return <SourceControlSingleRepoPanel />
  }
  return <SourceControlActiveWorkspacePanel />
})
