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
import { tabIdsWithRunningWork } from './bulk-close-running-work'

// Workspaces with a check or its question open; another bulk close there must not ask twice.
const checking = new Set<string>()

async function confirmStoppingWork(
  worktreeId: string | null,
  selectTabIds: () => string[],
  confirm: ReturnType<typeof useConfirmationDialog>
): Promise<boolean> {
  const checkKey = worktreeId ?? ''
  if (checking.has(checkKey)) {
    return false
  }
  checking.add(checkKey)
  try {
    const tabIds = selectTabIds()
    // A failed check cannot prove the tabs idle, so ask.
    const runningIds = worktreeId
      ? await tabIdsWithRunningWork(worktreeId, tabIds).catch(() => tabIds)
      : []
    const stillClosing = new Set(selectTabIds())
    if (
      !runningIds.some((id) => stillClosing.has(id)) ||
      useAppStore.getState().settings?.skipCloseTerminalWithRunningProcessConfirm === true
    ) {
      return true
    }
    return await confirm({
      title: translate('terminal.close.queuedTitle', 'Stop work in these tabs?'),
      description: translate('components.tab.bar.bulkClose.description', COPY.description),
      confirmLabel: translate(
        'components.terminal.pane.CloseTerminalDialog.stopAndClose',
        'Stop and close'
      ),
      confirmVariant: 'destructive'
    })
  } finally {
    checking.delete(checkKey)
  }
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
      void closeTabsAfterConfirmation(
        selectTabIds,
        () =>
          useAppStore.getState().settings?.skipCloseMultipleTabsConfirm === true
            ? confirmStoppingWork(worktreeId, selectTabIds, confirm)
            : confirmBulkClose(),
        closeTabs
      )
    },
    [confirm, worktreeId]
  )
}
