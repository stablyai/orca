import { toast } from 'sonner'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { PreservedBranchCleanup } from '../../../../../../shared/git/branches/preserved-branch-cleanup'

export async function showLazyPreservedBranchBatchToast(
  workspaceCount: number,
  branches: readonly PreservedBranchCleanup[]
): Promise<void> {
  await loadChunkWithRetry(() => import('./preserved-branch-batch-toast'), {
    reloadKey: 'preserved-branch-batch-toast',
    canRecover: () => false
  }).then(
    (toastModule) => toastModule.showPreservedBranchBatchToast(workspaceCount, branches),
    (error: unknown) => {
      console.error('Failed to load preserved-branch toast:', error)
      const hasActionable = branches.some((branch) => branch.expectedHead)
      toast.info(
        translate(
          'auto.components.sidebar.preserved.branch.batch.toast.0e0379f24a',
          '{{count}} branches kept',
          { count: branches.length, defaultValue_one: '{{count}} branch kept' }
        ),
        hasActionable
          ? {
              action: {
                label: translate(
                  'auto.components.sidebar.preserved.branch.batch.toast.review',
                  'Review'
                ),
                onClick: () =>
                  useAppStore.getState().openModal('preserved-branch-review', { branches })
              }
            }
          : undefined
      )
    }
  )
}
