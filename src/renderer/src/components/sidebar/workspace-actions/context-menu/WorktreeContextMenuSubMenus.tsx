import { WorktreeRemoveParentMenuItem } from './WorktreeRemoveParentMenuItem'
import {
  CircleX,
  Copy,
  FolderPlus,
  FolderTree,
  Folders,
  GitBranchPlus,
  GitFork,
  Workflow
} from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { ProjectGroupManagementItems } from '../../worktree-list/rows/ProjectGroupManagementItems'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getProjectGroupMoveTargets } from '../../../../../../shared/project/groups/project-group-move-targets'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import {
  getCurrentProjectGroup,
  getProjectGroupMoveTargetHosts
} from '@/store/project-groups/project-group-owner-routing'
import { ProjectGroupMoveTargetName } from '../../worktree-list/rows/ProjectGroupMoveTargetName'
import type { WorktreeContextMenuModel } from './use-worktree-context-menu-model'
import {
  getWorktreeParentPickerLabel,
  isWorktreeParentPickerDisabled
} from './worktree-context-menu-policy'

export function WorktreeCopySubMenu({ model }: { model: WorktreeContextMenuModel }) {
  const t = useTranslate()
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={model.isDeleting}>
        <Copy className="size-3.5" />
        {t('auto.components.sidebar.WorktreeContextMenu.copySubmenu', 'Copy')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuItem onSelect={model.handleCopyPath} disabled={model.isDeleting}>
          <Copy className="size-3.5" />
          {t('auto.components.sidebar.WorktreeContextMenu.copyPathOption', 'Path')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={model.handleCopyName} disabled={model.isDeleting}>
          <Copy className="size-3.5" />
          {t('auto.components.sidebar.WorktreeContextMenu.copyNameOption', 'Worktree Name')}
        </DropdownMenuItem>
        {model.worktree.firstAgentMessageRenameError ? (
          <DropdownMenuItem onSelect={model.handleCopyRenameError} disabled={model.isDeleting}>
            <Copy className="size-3.5" />
            {t('auto.components.sidebar.WorktreeContextMenu.copyAutoNameError', 'Auto-Name Error')}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

export function WorktreeLineageSubMenu({ model }: { model: WorktreeContextMenuModel }) {
  const t = useTranslate()
  const { isDeleting, validParentWorktreeId, hasParentLink } = model
  // Parenting is a git worktree concept; a folder workspace is only ever a parent.
  const offersParentPicker = !model.folderWorkspaceId && !(model.repo && isFolderRepo(model.repo))
  if (
    !model.canCreateChildWorktree &&
    !offersParentPicker &&
    !validParentWorktreeId &&
    !hasParentLink
  ) {
    return null
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={isDeleting}>
        <GitFork className="size-3.5" />
        {t('auto.components.sidebar.WorktreeContextMenu.lineageSubmenu', 'Parent & Children')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {model.canCreateChildWorktree ? (
          <DropdownMenuItem onSelect={model.handleNewChildWorktree} disabled={isDeleting}>
            <GitBranchPlus className="size-3.5" />
            {t(
              'auto.components.sidebar.WorktreeContextMenu.newChildWorktree',
              'New Child Worktree...'
            )}
          </DropdownMenuItem>
        ) : null}
        {offersParentPicker ? (
          <DropdownMenuItem
            onSelect={model.handleOpenParentPicker}
            disabled={isWorktreeParentPickerDisabled({
              isDeleting,
              eligibleParentCount: model.eligibleParentCount
            })}
          >
            <FolderTree className="size-3.5" />
            {getWorktreeParentPickerLabel(validParentWorktreeId, t)}
          </DropdownMenuItem>
        ) : null}
        {validParentWorktreeId ? (
          <DropdownMenuItem onSelect={model.handleOpenParent} disabled={isDeleting}>
            <Workflow className="size-3.5" />
            {t('auto.components.sidebar.WorktreeContextMenu.8d9cd19d09', 'Open Parent Worktree')}
          </DropdownMenuItem>
        ) : null}
        {hasParentLink ? (
          <WorktreeRemoveParentMenuItem
            worktree={model.worktree}
            onSelect={model.handleRemoveParentLink}
            disabled={isDeleting}
          />
        ) : null}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

// Kept here as well as the project header: that header menu only renders when grouping by project.
export function WorktreeProjectGroupSubMenu({ model }: { model: WorktreeContextMenuModel }) {
  const t = useTranslate()
  const { repo, projectGroups, isDeleting } = model
  if (!repo) {
    return null
  }
  const moveChoices = getProjectGroupMoveTargets(projectGroups, repo)
  const moveChoiceHosts = getProjectGroupMoveTargetHosts(projectGroups, moveChoices, repo)
  const currentGroup = getCurrentProjectGroup(projectGroups, repo)
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={isDeleting}>
        <Folders className="size-3.5" />
        {t('auto.components.sidebar.WorktreeContextMenu.projectGroupSubmenu', 'Project Group')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent scrollable>
        <DropdownMenuItem
          onSelect={() => model.changeGroupDialog({ type: 'create-from-repo', repo })}
          disabled={isDeleting}
        >
          <FolderPlus className="size-3.5" />
          {t('auto.components.sidebar.WorktreeContextMenu.503ec0f8e6', 'New group from project')}
        </DropdownMenuItem>
        {repo.projectGroupId ? (
          <DropdownMenuItem onSelect={model.handleRemoveProjectFromGroup} disabled={isDeleting}>
            <CircleX className="size-3.5" />
            {t('auto.components.sidebar.WorktreeContextMenu.d35dfeae58', 'Remove from group')}
          </DropdownMenuItem>
        ) : null}
        {moveChoices.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>
              {t('auto.components.sidebar.WorktreeContextMenu.76865d827f', 'Move to group')}
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={repo.projectGroupId ?? ''}
              onValueChange={model.handleMoveProjectToGroup}
            >
              {moveChoices.map((group) => (
                <DropdownMenuRadioItem
                  key={group.id}
                  value={group.id}
                  textValue={group.name}
                  disabled={isDeleting || repo.projectGroupId === group.id}
                >
                  <ProjectGroupMoveTargetName
                    name={group.name}
                    hostId={moveChoiceHosts.get(group.id)}
                  />
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        ) : null}
        {currentGroup ? (
          <>
            <DropdownMenuSeparator />
            <ProjectGroupManagementItems
              disabled={isDeleting}
              onRename={() =>
                model.changeGroupDialog({
                  type: 'rename',
                  groupId: currentGroup.id,
                  currentName: currentGroup.name,
                  hostId: getRepoExecutionHostId(currentGroup)
                })
              }
              onDelete={() =>
                model.changeGroupDialog({
                  type: 'delete',
                  groupId: currentGroup.id,
                  groupName: currentGroup.name,
                  hostId: getRepoExecutionHostId(currentGroup),
                  removeContainedProjects: false
                })
              }
            />
          </>
        ) : null}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
