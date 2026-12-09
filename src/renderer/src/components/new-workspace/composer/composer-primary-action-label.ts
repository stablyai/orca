import type { Translate } from '@/i18n/use-translate'
import { getFolderWorkspacePrimaryActionLabel } from '@/components/sidebar/workspace-creation/folder/folder-workspace-source-selection'

export function getQuickComposerPrimaryActionLabel(
  t: Translate,
  target: { isFolderWorkspace: boolean; startsInMainCheckout: boolean; selectedRepoIsGit: boolean }
): string {
  if (target.isFolderWorkspace) {
    return getFolderWorkspacePrimaryActionLabel(t)
  }
  if (target.startsInMainCheckout) {
    return t(
      'auto.components.NewWorkspaceComposerModal.startInMainCheckout',
      'Start in main checkout'
    )
  }
  return target.selectedRepoIsGit
    ? t('auto.components.NewWorkspaceComposerModal.createWorktree', 'Create worktree')
    : t('auto.components.NewWorkspaceComposerModal.createWorkspace', 'Create workspace')
}
