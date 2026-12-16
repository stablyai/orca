import { useEffect, useId, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import { isPinnedTabCloseRequestStale } from '@/store/slices/tabs/pinned-tab-close-confirm'

export default function PinnedTabCloseDialogSurface(): React.JSX.Element {
  const t = useTranslate()
  const checkboxId = useId()
  const request = useAppStoreKey('pinnedTabCloseConfirm')
  const confirmPinnedTabClose = appStoreActions.confirmPinnedTabClose
  const dismissPinnedTabClose = appStoreActions.dismissPinnedTabClose
  const updateSettings = appStoreActions.updateSettings
  const [dontAskAgain, setDontAskAgain] = useState(false)
  const [previousRequest, setPreviousRequest] = useState(request)
  // Why: a PTY exit or cleanup can remove the tab while its prompt is open; nothing else withdraws it.
  const requestTabGone = useAppStore((state) =>
    isPinnedTabCloseRequestStale(state, state.pinnedTabCloseConfirm)
  )
  useEffect(() => {
    if (requestTabGone) {
      appStoreActions.withdrawStalePinnedTabCloseRequests()
    }
  }, [requestTabGone])

  const tabLabel = request?.tabLabel.trim()
  const unsentNotes = request?.unsentNotes === true
  const unpinned = request?.unpinned === true

  // Reset new requests before paint without reviving a cancelled request’s checkbox state.
  if (request !== previousRequest) {
    setPreviousRequest(request)
    if (request !== null) {
      setDontAskAgain(false)
    }
  }

  const handleConfirm = (): void => {
    // A click the inter-request guard drops must not save the opt-out.
    if (confirmPinnedTabClose() && dontAskAgain) {
      void updateSettings(
        unpinned ? { confirmCloseUnpinnedTab: false } : { confirmClosePinnedTab: false }
      )
    }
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
      <DialogContent className="max-w-sm" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="text-sm">
            {unsentNotes
              ? t(
                  'auto.components.terminal.pane.PinnedTabCloseDialog.unsent_notes_title',
                  'Discard unsent notes?'
                )
              : unpinned
                ? t(
                    'auto.components.terminal.pane.PinnedTabCloseDialog.unpinned_title',
                    'Close tab?'
                  )
                : t(
                    'auto.components.terminal.pane.PinnedTabCloseDialog.6c190f295a',
                    'Close pinned tab?'
                  )}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {unsentNotes
              ? t(
                  'auto.components.terminal.pane.PinnedTabCloseDialog.unsent_notes_description',
                  "This tab has notes you haven't sent. Closing it discards them."
                )
              : unpinned
                ? t(
                    'auto.components.terminal.pane.PinnedTabCloseDialog.unpinned_description',
                    'Are you sure you want to close this tab?'
                  )
                : t(
                    'auto.components.terminal.pane.PinnedTabCloseDialog.0d1963f4a6',
                    'This tab is pinned. Are you sure you want to close it?'
                  )}
          </DialogDescription>
        </DialogHeader>
        {tabLabel ? (
          <p className="truncate text-xs font-medium text-foreground" title={tabLabel}>
            {tabLabel}
          </p>
        ) : null}
        {unsentNotes ? null : (
          <div className="flex items-center gap-2">
            <Checkbox
              id={checkboxId}
              checked={dontAskAgain}
              onCheckedChange={(checked) => setDontAskAgain(checked === true)}
            />
            <Label htmlFor={checkboxId} className="text-xs font-normal text-muted-foreground">
              {unpinned
                ? t(
                    'auto.components.terminal.pane.PinnedTabCloseDialog.dont_ask_again_unpinned',
                    "Don't ask again for unpinned tabs"
                  )
                : t(
                    'auto.components.terminal.pane.PinnedTabCloseDialog.dont_ask_again',
                    "Don't ask again for pinned tabs"
                  )}
            </Label>
          </div>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" size="sm" onClick={dismissPinnedTabClose}>
            {t('auto.components.terminal.pane.PinnedTabCloseDialog.0b38ee2f86', 'Cancel')}
          </Button>
          <Button type="button" variant="destructive" size="sm" autoFocus onClick={handleConfirm}>
            {t('auto.components.terminal.pane.PinnedTabCloseDialog.c337c9d75c', 'Close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
