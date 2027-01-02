import { useId } from 'react'
import { Trash2 } from 'lucide-react'
import { DropdownMenuItem, DropdownMenuShortcut } from '@/components/ui/dropdown-menu'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useTranslate } from '@/i18n/use-translate'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import { getPrimaryWorkspaceRemovalHint } from '../deletion/delete-worktree-dialog-copy'
import type { WorktreeContextMenuModel } from './use-worktree-context-menu-model'
import { shouldShowWorktreeContextMenuDeleteShortcut } from './use-worktree-context-menu-delete-shortcut'

export function WorktreeContextMenuDeleteItems({ model }: { model: WorktreeContextMenuModel }) {
  const t = useTranslate()
  const primaryHintId = useId()
  const deleteShortcut = useOptionalShortcutLabel('workspace.delete')
  const {
    batchDeleteWorktrees,
    contextDeletePending,
    deleteLabel,
    folderWorkspaceId,
    handleDelete,
    isMultiContext,
    lineageDescendantCount,
    repo,
    threadDeleteCount,
    worktree
  } = model
  const primary = !isMultiContext && worktree.isMainWorktree
  const projectMissing = primary && !repo
  if (primary && repo) {
    const git = isGitRepoKind(repo)
    return (
      <>
        <DropdownMenuItem
          variant="destructive"
          aria-disabled="true"
          aria-describedby={primaryHintId}
          onSelect={(event) => event.preventDefault()}
        >
          <Trash2 className="size-3.5" />
          {git
            ? t('auto.components.sidebar.WorktreeContextMenu.deleteWorktree', 'Delete Worktree')
            : t('auto.components.sidebar.WorktreeContextMenu.250de158fd', 'Remove Workspace')}
        </DropdownMenuItem>
        <div
          id={primaryHintId}
          className="max-w-64 px-2 pb-1 text-xs leading-4 text-muted-foreground"
        >
          {getPrimaryWorkspaceRemovalHint(t)}
        </div>
      </>
    )
  }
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
            : lineageDescendantCount > 0
              ? t(
                  'auto.components.sidebar.WorktreeContextMenu.deleteWithDescendants',
                  'Delete with Descendants…'
                )
              : t('auto.components.sidebar.WorktreeContextMenu.f4475537d8', 'Delete')
  return (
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
  )
}
