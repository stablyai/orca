import React from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'

export function GlobalRulesReloadDialog({
  open,
  canonicalDisplayPath,
  busy,
  returnFocusRef,
  onClose,
  onConfirm
}: {
  open: boolean
  canonicalDisplayPath: string
  busy: boolean
  returnFocusRef?: React.RefObject<HTMLElement | null>
  onClose: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) {
          onClose()
        }
      }}
    >
      <DialogContent
        busy={busy}
        initialFocus="cancel"
        size="form"
        onCloseAutoFocus={(event) => {
          const target = returnFocusRef?.current
          if (target?.isConnected && !target.hasAttribute('disabled')) {
            event.preventDefault()
            target.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t('settings.globalRules.reloadConfirm.title', 'Discard unsaved changes?')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'settings.globalRules.reloadConfirm.description',
              'Reloading from disk will replace your unsaved edits with the current contents of {{path}}.',
              { path: canonicalDisplayPath }
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t('settings.globalRules.reloadConfirm.cancel', 'Cancel')}
          </Button>
          <Button variant="destructive" disabled={busy} onClick={onConfirm}>
            {t('settings.globalRules.reloadConfirm.confirm', 'Discard and reload')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
