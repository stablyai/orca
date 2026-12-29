import React, { useCallback, useMemo } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { runSleepWorktrees } from './sleep-worktree-flow'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { appStoreActions } from '@/store/actions'

function readStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : []
}

const SleepTwinWorkspaceDialog = React.memo(function SleepTwinWorkspaceDialog() {
  const t = useTranslate()
  useUiLanguageRevision()
  const activeModal = useAppStoreKey('activeModal')
  const modalData = useAppStoreKey('modalData')
  const closeModal = appStoreActions.closeModal
  const isOpen = activeModal === 'confirm-sleep-twin'
  const worktreeIds = useMemo(() => readStrings(modalData.worktreeIds), [modalData.worktreeIds])
  const hostIds = useMemo(
    () =>
      readStrings(modalData.hostIds).flatMap((hostId): ExecutionHostId[] => {
        const parsed = parseExecutionHostId(hostId)
        return parsed ? [parsed.id] : []
      }),
    [modalData.hostIds]
  )
  const hostLabels = hostIds
    .map((hostId) => selectExecutionHostDisplayLabel(useAppStore.getState(), hostId))
    .join(', ')

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) {
        closeModal()
      }
    },
    [closeModal]
  )
  const handleConfirm = useCallback(() => {
    closeModal()
    void runSleepWorktrees(worktreeIds)
  }, [closeModal, worktreeIds])

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent size="confirm" scrollable>
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.sidebar.SleepTwinWorkspaceDialog.title', 'Sleep Workspace')}
          </DialogTitle>
          <DialogDescription className="break-words">
            {t(
              'auto.components.sidebar.SleepTwinWorkspaceDialog.alsoSleeps',
              'Also sleeps the copy on {{hosts}}',
              { hosts: hostLabels }
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => handleOpenChange(false)}>
            {t('auto.components.sidebar.SleepTwinWorkspaceDialog.cancel', 'Cancel')}
          </Button>
          <Button size="sm" onClick={handleConfirm}>
            {t('auto.components.sidebar.SleepTwinWorkspaceDialog.confirm', 'Sleep')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})

export default SleepTwinWorkspaceDialog
