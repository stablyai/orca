import { memo, useMemo } from 'react'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { getRepoExecutionHostId, isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { findProjectForRepo, getMainWorkspaceGitMembers } from '@/lib/workspace/project-git-members'
import { useOriginalFolderProject } from '../../folder-workspaces/use-original-folder-project'
import { OriginalFolderOverview } from '../../folder-workspaces/OriginalFolderOverview'
import { SourceControlPanelReady } from './panel-ready'
import { TaskFolderRepoSourceControl } from './task-folder-repo-source-control'
import { useSourceControlPanelModel } from './use-panel-model'
import { useSourceControlScope } from './worktree-scope'

function SourceControlSingleRepoPanel(): React.JSX.Element {
  const t = useTranslate()
  const model = useSourceControlPanelModel()
  const { activeRepo, activeWorktree, isFolder, worktreePath } = model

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
  const projects = useAppStoreKey('projects')
  const repositories = useAppStoreKey('repos')
  const project = useMemo(
    () => findProjectForRepo(projects, activeRepo?.id, activeWorktree?.projectId),
    [activeRepo?.id, activeWorktree?.projectId, projects]
  )
  const mainWorkspaceMembers = useMemo(() => {
    if (!activeRepo || !activeWorktree?.path) {
      return null
    }
    if (activeWorktree.taskFolderRoot || !activeWorktree.isMainWorktree) {
      return null
    }
    if (!isRepoOnCatalogHost(activeRepo) || isFolderRepo(activeRepo)) {
      return null
    }
    return getMainWorkspaceGitMembers({
      project,
      repositories,
      anchorRepo: activeRepo,
      anchorPath: activeWorktree.path,
      anchorHostId: getRepoExecutionHostId(activeRepo)
    })
  }, [activeRepo, activeWorktree, project, repositories])
  if (activeRepo && activeWorktree && originalProject) {
    return (
      <OriginalFolderOverview key={activeWorktree.id} repo={activeRepo} project={originalProject} />
    )
  }

  const panel = <SourceControlSingleRepoPanel />
  if (!activeRepo || !activeWorktree?.path) {
    return panel
  }
  const members = activeWorktree.taskFolderRoot
    ? activeWorktree.taskFolderMembers?.filter((member) => member.kind === 'git')
    : (mainWorkspaceMembers ?? undefined)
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
