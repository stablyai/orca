import { Trash2 } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuShortcut } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useTranslate } from '@/i18n/use-translate'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import type { WorktreeContextMenuModel } from './use-worktree-context-menu-model'
import { shouldShowWorktreeContextMenuDeleteShortcut } from './use-worktree-context-menu-delete-shortcut'

export function WorktreeContextMenuDeleteItems({ model }: { model: WorktreeContextMenuModel }) {
  const t = useTranslate()
  const deleteShortcut = useOptionalShortcutLabel('workspace.delete')
  const {
    batchDeleteWorktrees,
    contextDeletePending,
    deleteLabel,
    folderWorkspaceId,
    handleDelete,
    isMultiContext,
    lineageDescendantCount,
    removesProject,
    repo,
    threadDeleteCount,
    worktree
  } = model
  const projectMissing = !isMultiContext && worktree.isMainWorktree && !removesProject
  const removesMissingProjectRow =
    !isMultiContext &&
    !folderWorkspaceId &&
    threadDeleteCount === 0 &&
    !worktree.isMainWorktree &&
    repo == null &&
    !isPairedWebClientWindow()
  const label = contextDeletePending
    ? t('auto.components.sidebar.WorktreeContextMenu.b42391d8bf', 'Deleting…')
    : threadDeleteCount > 1
      ? t('threads.deleteCountMenu', 'Delete {{count}} Threads', { count: threadDeleteCount })
      : threadDeleteCount === 1
        ? t('threads.deleteMenu', 'Delete Thread')
        : isMultiContext
          ? deleteLabel
          : folderWorkspaceId
            ? t('auto.components.sidebar.WorktreeContextMenu.250de158fd', 'Remove Workspace')
            : removesProject
              ? t(
                  'auto.components.sidebar.WorktreeContextMenu.f5ac91531d',
                  'Remove Project from Orca'
                )
              : removesMissingProjectRow
                ? t('auto.components.sidebar.ForgetSshWorkspaceDialog.forget', 'Remove from Orca')
                : lineageDescendantCount > 0
                  ? t(
                      'auto.components.sidebar.WorktreeContextMenu.deleteWithDescendants',
                      'Delete with Descendants…'
                    )
                  : t('auto.components.sidebar.WorktreeContextMenu.f4475537d8', 'Delete')
  return (
    <>
      {/* Git cannot remove primary checkouts; keep disabled Delete beside the enabled Remove Project action. Folder projects have no checkout. */}
      {!isMultiContext && removesProject && repo && isGitRepoKind(repo) ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuItem
              variant="destructive"
              disabled
              className="data-[disabled]:pointer-events-auto"
            >
              <Trash2 className="size-3.5" />
              {t('auto.components.sidebar.WorktreeContextMenu.deleteWorktree', 'Delete Worktree')}
            </DropdownMenuItem>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={8} className="max-w-[200px]">
            {t(
              'auto.components.sidebar.WorktreeContextMenu.primaryDeleteDisabled',
              "Primary worktree — can't be deleted. Remove the project instead."
            )}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {/* Use Radix’s direct title prop for project-removal copy; wrapper elements break flat roving-keyboard navigation. */}
      <DropdownMenuItem
        variant="destructive"
        onSelect={handleDelete}
        disabled={
          contextDeletePending ||
          projectMissing ||
          (isMultiContext && batchDeleteWorktrees.length + threadDeleteCount === 0)
        }
        title={
          projectMissing
            ? t(
                'auto.components.sidebar.WorktreeContextMenu.e091caab15',
                'The project could not be found'
              )
            : undefined
        }
      >
        <Trash2 className="size-3.5" />
        {label}
        {shouldShowWorktreeContextMenuDeleteShortcut({
          isMultiContext,
          worktree,
          batchDeleteCount: batchDeleteWorktrees.length + threadDeleteCount
        }) && deleteShortcut ? (
          <DropdownMenuShortcut>{deleteShortcut}</DropdownMenuShortcut>
        ) : null}
      </DropdownMenuItem>
    </>
  )
}
