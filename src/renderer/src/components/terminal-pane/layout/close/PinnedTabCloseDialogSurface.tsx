import { useId, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

export default function PinnedTabCloseDialogSurface(): React.JSX.Element {
  const t = useTranslate()
  const checkboxId = useId()
  const request = useAppStoreKey('pinnedTabCloseConfirm')
  const confirmPinnedTabClose = appStoreActions.confirmPinnedTabClose
  const dismissPinnedTabClose = appStoreActions.dismissPinnedTabClose
  const updateSettings = appStoreActions.updateSettings
  const [dontAskAgain, setDontAskAgain] = useState(false)
  const [previousRequest, setPreviousRequest] = useState(request)

  const tabLabel = request?.tabLabel.trim()
  const count = request?.batch?.count ?? 1
  const unsentNotes = request?.unsentNotes === true

  // Reset new requests before paint without reviving a cancelled request’s checkbox state.
  if (request !== previousRequest) {
    setPreviousRequest(request)
    if (request !== null) {
      setDontAskAgain(false)
    }
  }

  const handleConfirm = (): void => {
    if (dontAskAgain) {
      void updateSettings({ confirmClosePinnedTab: false })
    }
    confirmPinnedTabClose()
  }

  return (
    <Dialog
      open={request !== null}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          dismissPinnedTabClose()
        }
      }}
    >
      <DialogContent size="confirm" {...(tabLabel ? {} : { 'aria-describedby': undefined })}>
        <DialogHeader>
          <DialogTitle>
            {count > 1
              ? t(
                  'auto.components.terminal.pane.PinnedTabCloseDialog.discard_batch',
                  'Discard notes and close {{count}} pages?',
                  { count }
                )
              : unsentNotes
                ? t(
                    'auto.components.terminal.pane.PinnedTabCloseDialog.unsent_notes_title',
                    'Discard unsent notes?'
                  )
                : t(
                    'auto.components.terminal.pane.PinnedTabCloseDialog.6c190f295a',
                    'Close pinned tab?'
                  )}
          </DialogTitle>
          {tabLabel ? (
            <DialogDescription className="mt-0.5">
              <span className="block truncate" title={tabLabel}>
                {tabLabel}
              </span>
            </DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogFooter
          start={
            unsentNotes ? null : (
              <div className="flex items-center gap-2">
                <Checkbox
                  id={checkboxId}
                  checked={dontAskAgain}
                  onCheckedChange={(checked) => setDontAskAgain(checked === true)}
                />
                <Label htmlFor={checkboxId} variant="dialog-muted">
                  {t('auto.components.confirmation.dialog.92bac3217e', "Don't ask again")}
                </Label>
              </div>
            )
          }
        >
          <DialogCancel variant="ghost">
            {t('auto.components.terminal.pane.PinnedTabCloseDialog.0b38ee2f86', 'Cancel')}
          </DialogCancel>
          <Button type="button" variant="destructive" size="sm" autoFocus onClick={handleConfirm}>
            {unsentNotes
              ? t(
                  'auto.components.terminal.pane.PinnedTabCloseDialog.unsent_notes_discard',
                  'Discard'
                )
              : t('auto.components.terminal.pane.PinnedTabCloseDialog.c337c9d75c', 'Close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
