import { useCallback } from 'react'
import { useAppStore } from '@/store'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/lib/confirmation/confirmation-skip-preference'
import { translate } from '@/i18n/i18n'
import {
  BULK_TAB_CLOSE_COPY as COPY,
  closeTabsAfterConfirmation,
  type BulkTabCloseScope
} from '../../../../../shared/workspace-layout/tab-groups/bulk-tab-close-confirmation'
import { closeTabsInTurn } from './bulk-close-turns'
import { selectedTabsHaveRunningWork } from './bulk-close-running-work'

async function confirmStoppingWork(
  worktreeId: string,
  selectTabIds: () => string[],
  confirm: ReturnType<typeof useConfirmationDialog>
): Promise<boolean> {
  const asksAboutWork = (): boolean =>
    useAppStore.getState().settings?.skipCloseTerminalWithRunningProcessConfirm !== true
  // A failed check cannot prove the tabs idle, so ask.
  const mustAsk =
    asksAboutWork() &&
    (await selectedTabsHaveRunningWork(worktreeId, selectTabIds).catch(() => true)) &&
    asksAboutWork()
  if (!mustAsk) {
    return true
  }
  return confirm({
    title: translate('terminal.close.queuedTitle', 'Stop work in these tabs?'),
    description: translate('components.tab.bar.bulkClose.description', COPY.description),
    confirmLabel: translate(
      'components.terminal.pane.CloseTerminalDialog.stopAndClose',
      'Stop and close'
    ),
    confirmVariant: 'destructive'
  })
}

export function useBulkTabCloseConfirmation(worktreeId: string | null) {
  const confirm = useConfirmationDialog()
  return useCallback(
    (
      scope: BulkTabCloseScope,
      selectTabIds: () => string[],
      closeTabs: (tabIds: string[]) => void
    ): void => {
      const confirmBulkClose = (): Promise<boolean> => {
        const titles = {
          others: translate('components.tab.bar.bulkClose.others', COPY.title.others),
          right: translate('components.tab.bar.bulkClose.right', COPY.title.right),
          left: translate('components.tab.bar.bulkClose.left', COPY.title.left),
          editors: translate('components.tab.bar.bulkClose.editors', COPY.title.editors)
        }
        return confirm({
          title: titles[scope],
          description: translate('components.tab.bar.bulkClose.description', COPY.description),
          confirmLabel: translate('components.tab.bar.bulkClose.confirm', COPY.confirm),
          confirmVariant: 'destructive',
          dontAskAgain: {
            onConfirmed: () => persistConfirmationSkipPreference('skipCloseMultipleTabsConfirm')
          }
        })
      }
      if (worktreeId && useAppStore.getState().settings?.skipCloseMultipleTabsConfirm === true) {
        void closeTabsInTurn(
          worktreeId,
          selectTabIds,
          (selectPendingTabIds) => confirmStoppingWork(worktreeId, selectPendingTabIds, confirm),
          closeTabs
        )
        return
      }
      void closeTabsAfterConfirmation(selectTabIds, confirmBulkClose, closeTabs)
    },
    [confirm, worktreeId]
  )
}
