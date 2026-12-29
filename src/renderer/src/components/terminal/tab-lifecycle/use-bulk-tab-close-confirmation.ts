import { workerCloseDecision } from '@/lib/agent-session/resume/history/cli-chat-resume-worker-guard'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { useCallback } from 'react'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import {
  BULK_TAB_CLOSE_COPY as COPY,
  closeTabsAfterConfirmation,
  type BulkTabCloseScope
} from '../../../../../shared/workspace-layout/tab-groups/bulk-tab-close-confirmation'

export function useBulkTabCloseConfirmation() {
  const confirm = useConfirmationDialog()
  return useCallback(
    (
      scope: BulkTabCloseScope,
      selectTabIds: (include: (tab: Tab | string) => boolean) => string[],
      closeTabs: (tabIds: string[]) => void
    ): void => {
      let skippedWorker = false
      void closeTabsAfterConfirmation(
        () => {
          skippedWorker = false
          const state = useAppStore.getState()
          const ids = selectTabIds((tab) => {
            const worker =
              typeof tab === 'string'
                ? workerCloseDecision(state, tab)
                : tab.contentType === 'terminal' &&
                  workerCloseDecision(state, tab.entityId, undefined, tab.executionHostId)
            if (worker) {
              skippedWorker = true
              return false
            }
            return true
          })
          if (!ids.length && skippedWorker) {
            toast.info(translate('terminal.close.workerOnly', 'Worker terminals stay open'), {
              id: 'worker-bulk-close'
            })
          }
          return ids
        },
        () => {
          const titles = {
            others: translate('components.tab.bar.bulkClose.others', COPY.title.others),
            right: translate('components.tab.bar.bulkClose.right', COPY.title.right),
            left: translate('components.tab.bar.bulkClose.left', COPY.title.left),
            editors: translate('components.tab.bar.bulkClose.editors', COPY.title.editors)
          }
          return confirm({
            title: titles[scope],
            description: skippedWorker
              ? translate(
                  'terminal.close.workerBulk',
                  'Pinned tabs and worker terminals will stay open.'
                )
              : translate('components.tab.bar.bulkClose.description', COPY.description),
            confirmLabel: translate('components.tab.bar.bulkClose.confirm', COPY.confirm),
            confirmVariant: 'destructive'
          })
        },
        closeTabs
      )
    },
    [confirm]
  )
}
