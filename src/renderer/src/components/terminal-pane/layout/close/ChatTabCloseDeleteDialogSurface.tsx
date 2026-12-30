import { useEffect, useId, useRef, useState } from 'react'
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
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { useChatTabCloseDeleteConfirmStore } from '@/store/slices/tabs/closing/chat-tab-close-delete-confirm'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'

export default function ChatTabCloseDeleteDialogSurface(): React.JSX.Element {
  const t = useTranslate()
  const checkboxId = useId()
  const request = useChatTabCloseDeleteConfirmStore((state) => state.chatTabCloseDeleteConfirm)
  const confirmCloseOnly = useChatTabCloseDeleteConfirmStore((state) => state.confirmCloseOnly)
  const confirmCloseAndDelete = useChatTabCloseDeleteConfirmStore(
    (state) => state.confirmCloseAndDelete
  )
  const dismiss = useChatTabCloseDeleteConfirmStore((state) => state.dismissChatTabCloseDelete)
  const pinnedRequest = useAppStoreKey('pinnedTabCloseConfirm')
  const runningRequest = useRunningTerminalCloseConfirmStore(
    (state) => state.runningTerminalCloseConfirm
  )
  const updateSettings = appStoreActions.updateSettings

  const [dontAskAgain, setDontAskAgain] = useState(false)
  const [previousRequestId, setPreviousRequestId] = useState<number | null>(
    request?.requestId ?? null
  )
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  if ((request?.requestId ?? null) !== previousRequestId) {
    setPreviousRequestId(request?.requestId ?? null)
    if (request !== null) {
      setDontAskAgain(false)
    }
  }

  const open = request !== null && pinnedRequest === null && runningRequest === null

  useEffect(() => {
    if (open) {
      closeButtonRef.current?.focus()
    }
  }, [open, request?.requestId])

  const tabLabel = request?.tabLabel.trim()

  const handleCloseOnly = (): void => {
    if (dontAskAgain) {
      void updateSettings({ promptDeleteChatOnClose: false })
    }
    confirmCloseOnly()
  }

  const handleCloseAndDelete = (): void => {
    if (dontAskAgain) {
      void updateSettings({ promptDeleteChatOnClose: false })
    }
    confirmCloseAndDelete()
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          dismiss()
        }
      }}
    >
      <DialogContent size="confirm">
        <DialogHeader>
          <DialogTitle>{t('chats.closeDelete.title', 'Close chat?')}</DialogTitle>
          <DialogDescription className="mt-0.5">
            {tabLabel ? (
              <span className="block truncate font-medium text-foreground" title={tabLabel}>
                {tabLabel}
              </span>
            ) : null}
            <span className={tabLabel ? 'mt-1 block' : 'block'}>
              {t(
                'chats.closeDelete.description',
                'Keep this chat in history, or delete it permanently?'
              )}
            </span>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter
          start={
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
          }
        >
          <DialogCancel variant="ghost">
            {t('auto.components.terminal.pane.PinnedTabCloseDialog.0b38ee2f86', 'Cancel')}
          </DialogCancel>
          <Button type="button" variant="destructive" size="sm" onClick={handleCloseAndDelete}>
            {t('chats.closeDelete.closeAndDelete', 'Close & Delete')}
          </Button>
          <Button
            ref={closeButtonRef}
            type="button"
            variant="default"
            size="sm"
            autoFocus
            onClick={handleCloseOnly}
          >
            {t('auto.components.terminal.pane.PinnedTabCloseDialog.c337c9d75c', 'Close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
