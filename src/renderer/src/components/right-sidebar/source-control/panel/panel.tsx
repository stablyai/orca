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
    const hasLocalMultiRepoMembers =
      Boolean(activeWorktree.taskFolderRoot) &&
      (activeWorktree.taskFolderMembers?.some((member) => member.kind === 'git') ?? false) &&
      (!activeWorktree.hostId || activeWorktree.hostId === 'local')
    if (hasLocalMultiRepoMembers && activeWorktree.taskFolderRoot) {
      return (
        <div className="flex h-full flex-col overflow-auto scrollbar-sleek">
          <TaskFolderUnifiedSourceControl
            key={activeWorktree.id}
            worktreeId={activeWorktree.id}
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
