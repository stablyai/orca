import { DEFAULT_WORKSPACE_STATUSES } from '../../../../src/shared/workspace/status/workspace-status-defaults'
import type { Translate } from '../../i18n/mobile-i18n'

/** Translate only shipped status names, as desktop does; names set on the host stay literal. */
export function translateWorkspaceStatusLabel(
  status: { id: string; label: string },
  t: Translate
): string {
  const shipped = DEFAULT_WORKSPACE_STATUSES.find((entry) => entry.id === status.id)
  if (!shipped || (status.label.trim() && status.label !== shipped.label)) {
    return status.label
  }
  switch (shipped.id) {
    case 'todo':
      return t('worktree.workspaceStatus.todo', 'Todo')
    case 'in-progress':
      return t('worktree.workspaceStatus.inProgress', 'In progress')
    case 'in-review':
      return t('worktree.workspaceStatus.inReview', 'In review')
    case 'completed':
      return t('worktree.workspaceStatus.done', 'Done')
  }
}

export function workspaceGroupLabels(t: Translate) {
  return {
    pinned: t('worktree.workspaceListSections.pinned', 'Pinned'),
    all: t('worktree.workspaceListSections.all', 'All'),
    done: t('worktree.workspaceListSections.done', 'Done'),
    'in-review': t('worktree.workspaceListSections.inReview', 'In review'),
    'in-progress': t('worktree.workspaceListSections.inProgress', 'In progress'),
    closed: t('worktree.workspaceListSections.closed', 'Closed')
  }
}
