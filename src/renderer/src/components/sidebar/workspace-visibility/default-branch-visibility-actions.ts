import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'

/** A deliberate choice from any control answers the one-shot notice too. */
export function setDefaultBranchHiddenByUser(hidden: boolean): void {
  const store = useAppStore.getState()
  store.setHideDefaultBranchWorkspace(hidden)
  store.markDefaultBranchHiddenNoticeSeen()
}

/** Revealing a hidden default branch shows it, saying how to hide it again. */
export function showDefaultBranchForReveal(): void {
  setDefaultBranchHiddenByUser(false)
  toast.success(
    translate('sidebar.defaultBranchHiddenNotice.revealedToast', 'Showing default branch'),
    {
      description: translate(
        'sidebar.defaultBranchHiddenNotice.revealedToastDescription',
        'Hide it again from Workspace options, under Filters.'
      ),
      action: {
        label: translate('sidebar.defaultBranchHiddenNotice.undo', 'Undo'),
        onClick: () => useAppStore.getState().setHideDefaultBranchWorkspace(true)
      }
    }
  )
}

/** Show from the one-shot line: lift the hide and point at where it lives. */
export function showDefaultBranchWorkspaces(): void {
  const store = useAppStore.getState()
  store.setHideDefaultBranchWorkspace(false)
  store.markDefaultBranchHiddenNoticeSeen()
  store.setWorkspaceOptionsHint('default-branch-shown')
}

/** Hide from a default-branch row's menu, with a way back. */
export function hideDefaultBranchWorkspaces(): void {
  const store = useAppStore.getState()
  setDefaultBranchHiddenByUser(true)
  if (store.workspaceOptionsHint === 'default-branch-shown') {
    store.setWorkspaceOptionsHint(null)
  }
  toast.success(
    translate(
      'sidebar.defaultBranchHiddenNotice.hiddenToast',
      'Default branch hidden in all projects'
    ),
    {
      description: translate(
        'sidebar.defaultBranchHiddenNotice.hiddenToastDescription',
        'Show it again from Workspace options, under Filters.'
      ),
      action: {
        label: translate('sidebar.defaultBranchHiddenNotice.undo', 'Undo'),
        onClick: () => useAppStore.getState().setHideDefaultBranchWorkspace(false)
      }
    }
  )
}
